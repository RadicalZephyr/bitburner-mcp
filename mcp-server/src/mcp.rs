//! The MCP side: what the client can see and call.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use anyhow::{Context, Result};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
    Implementation, JsonObject, ListToolsResult, PaginatedRequestParams, ServerCapabilities,
    ServerConfig, ServerNotification, SubscriptionFilter, ToolListChangedNotification,
};
use rmcp::service::{
    NotificationContext, RequestContext, ServerInitializeError, SubscriptionContext,
};
use rmcp::{RoleServer, ServerHandler, ServiceExt};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

use crate::augment::{self, Install};
use crate::catalog::{Catalog, RunsIn, Session, Tier};
use crate::game::{CallError, Game, Kind};
use crate::sync::{self, Sync};
use crate::{api, guide, loops, permission, play_style, scripts_folder};

/// How long whether it's the late game has to stay the same before clients hear
/// of it. It's briefly unknown when the game connects again.
const SETTLE: Duration = Duration::from_millis(500);

/// How often to check whether a client that we tell about changes is still there.
const STILL_THERE: Duration = Duration::from_secs(60);

/// Serve MCP over a byte stream until the client closes it, with
/// what `session` allows, running tools in `game`. Messages are newline-delimited JSON-RPC.
pub(crate) async fn serve<R, W>(
    reader: R,
    writer: W,
    game: Game,
    session: Session,
    data_folder: PathBuf,
) -> Result<()>
where
    R: AsyncRead + Send + Unpin + 'static,
    W: AsyncWrite + Send + Unpin + 'static,
{
    // It writes files, so it takes a writer.
    let may_sync = session.sync && session.tier >= Tier::Writer;
    let folder = session.scripts.clone().filter(|_| may_sync);
    let sync = folder.map(Sync::new);
    let server = McpServer {
        catalog: Catalog::load(&session)?,
        late_catalog: Catalog::load(&Session {
            late_game: true,
            ..session.clone()
        })?,
        late_game: game.late_game(),
        told: AtomicBool::new(false),
        told_freeze: AtomicU64::new(0),
        game,
        sync,
        session,
        data_folder,
    };
    let running = match server.serve((reader, writer)).await {
        Ok(running) => running,
        // The client left before its first request. That's a clean exit too.
        Err(ServerInitializeError::ConnectionClosed(_)) => return Ok(()),
        Err(err) => return Err(err).context("starting the MCP session"),
    };
    running.waiting().await.context("running the MCP session")?;
    Ok(())
}

struct McpServer {
    catalog: Catalog,
    /// The one for when the player has finished a BitNode.
    late_catalog: Catalog,
    late_game: watch::Receiver<bool>,
    /// Whether we've told the model that they have.
    told: AtomicBool,
    /// The last time the game was frozen that we've told the model about.
    told_freeze: AtomicU64,
    game: Game,
    sync: Option<Sync>,
    session: Session,
    /// Where to keep what we have to remember.
    data_folder: PathBuf,
}

impl McpServer {
    /// Whether this session may know what comes later in the game: because the
    /// person said so, or because they've been there.
    fn is_late_game(&self) -> bool {
        self.session.late_game || *self.late_game.borrow()
    }

    fn catalog(&self) -> &Catalog {
        if self.is_late_game() {
            &self.late_catalog
        } else {
            &self.catalog
        }
    }

    /// What to tell the model once, when we've found out that it's the late game.
    fn news(&self) -> Option<&'static str> {
        let news = !self.session.late_game && *self.late_game.borrow();
        (news && !self.told.swap(true, Ordering::Relaxed)).then_some(guide::REACHED_LATE_GAME)
    }

    /// Wait until there are other tools than before.
    async fn tools_change(&self, known: &mut bool) {
        let mut late_game = self.late_game.clone();
        loop {
            let now = *late_game.borrow_and_update();
            if self.session.late_game || now == *known {
                if late_game.changed().await.is_err() {
                    std::future::pending::<()>().await;
                }
                continue;
            }
            sleep(SETTLE).await;
            if *late_game.borrow() == now {
                *known = now;
                return;
            }
        }
    }

    /// Why this call would probably freeze the game, or whatever else keeps us
    /// from finding out. The player can have changed a script since it was
    /// saved, so this reads it from the game.
    async fn would_freeze(&self, tool: &str, args: &JsonObject) -> Result<(), String> {
        let text = |name| args.get(name).and_then(Value::as_str);
        let path = match tool {
            "run_code" => {
                return match loops::problem_in_body(text("code").unwrap_or_default()) {
                    None => Ok(()),
                    Some(problem) => Err(format!(
                        "The code wasn't run, because it would probably freeze the game. {problem}"
                    )),
                };
            }
            "run_script" => text("path"),
            "install" => text("then"),
            _ => None,
        };
        let Some(path) = path else {
            return Ok(());
        };
        let reading = Kind {
            only_reads: true,
            ..Kind::default()
        };
        let args = serde_json::json!({"path": path});
        match self.game.call_as("read_file", args, reading).await {
            Ok(Value::String(code)) => match loops::problem(path, &code) {
                None => Ok(()),
                Some(problem) => Err(format!(
                    "`{path}` wasn't started, because it would probably freeze the game. {problem}"
                )),
            },
            // The tool itself says it better, like that there's no such file.
            Ok(_) | Err(CallError::Failed(_)) => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    }

    /// What's wrong with the script that this call has just saved.
    async fn saved_note(&self, tool: &str, args: &JsonObject) -> Option<String> {
        let text = |name| args.get(name).and_then(Value::as_str);
        let path = text("path")?;
        match tool {
            "write_file" => loops::note(path, text("content")?),
            "push_script" => {
                let folder = self.session.scripts.as_ref()?;
                let content = scripts_folder::read(folder, path).await.ok()?;
                loops::note(path, &content)
            }
            _ => None,
        }
    }

    /// Run one of the tools that don't happen in the game, or not only there.
    async fn run_here(&self, tool: &str, args: &JsonObject) -> Result<Value, String> {
        let path = |name| args.get(name).and_then(Value::as_str);
        match (tool, &self.session.scripts) {
            ("read_guide", _) => guide::read(path("page"), self.is_late_game()).map(Value::String),
            ("read_api", _) => api::read(
                path("name"),
                self.is_late_game(),
                self.game.version().as_ref(),
            )
            .map(Value::String),
            ("play_style", _) => {
                let args = Value::Object(args.clone());
                let advice = play_style::play_style(&self.data_folder, &args).await;
                advice.map(Value::String).map_err(|err| err.to_string())
            }
            ("push_script", Some(folder)) => {
                let path = path("path").unwrap_or_default();
                let content = scripts_folder::read(folder, path)
                    .await
                    .map_err(|err| err.to_string())?;
                // The game's own tool, so that its rules hold here too.
                let mut args = args.clone();
                args.insert("content".to_owned(), content.into());
                let written = self.game.call("write_file", Value::Object(args)).await;
                written.map_err(|err| err.to_string())
            }
            _ => Err(format!("The MCP server can't run {tool}.")),
        }
    }
}

impl ServerHandler for McpServer {
    fn get_info(&self) -> ServerConfig {
        let capabilities = ServerCapabilities::builder()
            .enable_tools()
            .enable_tool_list_changed()
            .build();
        let config = ServerConfig::new(capabilities)
            .with_server_info(Implementation::new(env!("CARGO_PKG_NAME"), crate::VERSION));
        let guide = (!self.session.late_game).then(|| guide::instructions(self.is_late_game()));
        let sync = self.sync.as_ref().map(|_| sync::INSTRUCTIONS.to_owned());
        let instructions: Vec<_> = guide.into_iter().chain(sync).collect();
        if instructions.is_empty() {
            config
        } else {
            config.with_instructions(instructions.join("\n\n"))
        }
    }

    fn accepted_subscription_filter(
        &self,
        requested: &SubscriptionFilter,
    ) -> Option<SubscriptionFilter> {
        Some(requested.clone())
    }

    /// The tools change when the player gets to the late game. And a client that
    /// starts listening may have its list from the daemon before this one, so
    /// tell it to ask again.
    async fn listen(&self, context: SubscriptionContext) -> Result<(), ErrorData> {
        let mut known = *self.late_game.borrow();
        let tell = async {
            loop {
                let changed = ToolListChangedNotification::default();
                let sent = context
                    .sink()
                    .send(ServerNotification::ToolListChangedNotification(changed))
                    .await;
                if let Err(err) = sent {
                    tracing::debug!(%err, "client isn't listening for tool changes");
                }
                self.tools_change(&mut known).await;
            }
        };
        tokio::select! {
            () = tell => {}
            () = context.cancelled() => {}
        }
        Ok(())
    }

    /// Clients that use the `initialize` handshake don't ask to hear of changes.
    async fn on_initialized(&self, context: NotificationContext<RoleServer>) {
        let mut known = *self.late_game.borrow();
        while !context.peer.is_transport_closed() {
            let changed = timeout(STILL_THERE, self.tools_change(&mut known)).await;
            if changed.is_ok() && context.peer.notify_tool_list_changed().await.is_err() {
                return;
            }
        }
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(self.catalog().tools()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        // One above the client's tier looks just like one that doesn't exist.
        let Some(entry) = self.catalog().get(&request.name) else {
            return Err(ErrorData::invalid_params(
                format!("Unknown tool: {}", request.name),
                None,
            ));
        };
        let args = request.arguments.unwrap_or_default();
        if let Err(err) = entry.check(&args) {
            return Ok(CallToolResult::error(vec![ContentBlock::text(err.to_string())]).into());
        }
        if entry.tier > self.session.tier {
            let client = context.client_info().map(|client| client.name);
            let asked = tokio::select! {
                asked = permission::ask(&self.game, entry.tier, client.as_deref()) => asked,
                () = context.ct.cancelled() => Err(CallError::Cancelled.to_string()),
            };
            if let Err(err) = asked {
                return Ok(CallToolResult::error(vec![ContentBlock::text(err)]).into());
            }
        }
        let from_game = entry.runs_in != RunsIn::Daemon;
        let mut notes = Vec::new();
        if from_game && let Some(sync) = &self.sync {
            notes.extend(sync.run(&self.game).await);
        }
        let work = async {
            self.would_freeze(&request.name, &args).await?;
            match entry.runs_in {
                RunsIn::Game => {
                    let kind = Kind {
                        extra: entry.extra_time,
                        only_reads: entry.only_reads,
                        can_wait: !entry.extra_time.is_zero(),
                    };
                    let args = Value::Object(args.clone());
                    let call = self.game.call_as(&request.name, args, kind);
                    call.await.map_err(|err| err.to_string())
                }
                RunsIn::Both => {
                    let client = context.client_info().map(|client| client.name);
                    let args = Value::Object(args.clone());
                    let install = Install {
                        args: &args,
                        ask: !self.session.install_unasked,
                        app: permission::app_name(client.as_deref()),
                        extra: entry.extra_time,
                    };
                    augment::install(&self.game, install).await
                }
                RunsIn::Daemon => self.run_here(&request.name, &args).await,
            }
        };
        let answer = tokio::select! {
            answer = work => answer,
            // The client doesn't read this. Leaving is what counts.
            () = context.ct.cancelled() => Err(CallError::Cancelled.to_string()),
        };
        if answer.is_ok() {
            notes.extend(self.saved_note(&request.name, &args).await);
        }
        let mut result = match answer {
            // Text goes as it is. As JSON, a file would be full of escapes.
            Ok(Value::String(text)) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Ok(value) => CallToolResult::success(vec![ContentBlock::text(value.to_string())]),
            // A tool error rather than a protocol error, so the client shows
            // the text to the user.
            Err(err) => CallToolResult::error(vec![ContentBlock::text(err)]),
        };
        result
            .content
            .extend(notes.into_iter().map(ContentBlock::text));
        result.content.extend(self.news().map(ContentBlock::text));
        if from_game && result.is_error != Some(true) {
            let freeze = self.game.freeze_since(&self.told_freeze);
            result.content.extend(freeze.map(ContentBlock::text));
        }
        Ok(result.into())
    }
}
