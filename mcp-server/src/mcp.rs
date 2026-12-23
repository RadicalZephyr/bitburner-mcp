//! The MCP side: what the client can see and call.

use std::path::PathBuf;

use anyhow::{Context, Result};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
    Implementation, JsonObject, ListToolsResult, PaginatedRequestParams, ServerCapabilities,
    ServerConfig, ServerNotification, SubscriptionFilter, ToolListChangedNotification,
};
use rmcp::service::{RequestContext, ServerInitializeError, SubscriptionContext};
use rmcp::{RoleServer, ServerHandler, ServiceExt};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::catalog::{Catalog, RunsIn, Session, Tier};
use crate::game::{CallError, Game, Kind};
use crate::sync::{self, Sync};
use crate::{api, guide, permission, play_style, scripts_folder};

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
    game: Game,
    sync: Option<Sync>,
    session: Session,
    /// Where to keep what we have to remember.
    data_folder: PathBuf,
}

impl McpServer {
    /// Run one of the tools that don't happen in the game, or not only there.
    async fn run_here(&self, tool: &str, args: &JsonObject) -> Result<Value, String> {
        let path = |name| args.get(name).and_then(Value::as_str);
        match (tool, &self.session.scripts) {
            ("read_guide", _) => {
                guide::read(path("page"), self.session.late_game).map(Value::String)
            }
            ("read_api", _) => api::read(path("name"), self.session.late_game).map(Value::String),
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
        let guide = (!self.session.late_game).then_some(guide::INSTRUCTIONS);
        let sync = self.sync.as_ref().map(|_| sync::INSTRUCTIONS);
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

    /// The catalog never changes while we run. But a client that starts
    /// listening may have its list from the daemon before this one, so tell it
    /// to ask again.
    async fn listen(&self, context: SubscriptionContext) -> Result<(), ErrorData> {
        let changed = ToolListChangedNotification::default();
        let sent = context
            .sink()
            .send(ServerNotification::ToolListChangedNotification(changed))
            .await;
        if let Err(err) = sent {
            tracing::debug!(%err, "client isn't listening for tool changes");
        }
        context.cancelled().await;
        Ok(())
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(self.catalog.tools()))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        // One above the client's tier looks just like one that doesn't exist.
        let Some(entry) = self.catalog.get(&request.name) else {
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
        let mut note = None;
        let answer = match entry.runs_in {
            RunsIn::Game => {
                if let Some(sync) = &self.sync {
                    note = sync.run(&self.game).await;
                }
                let args = Value::Object(args);
                let kind = Kind {
                    extra: entry.extra_time,
                    only_reads: entry.only_reads,
                };
                let call = self.game.call_as(&request.name, args, kind);
                let answer = tokio::select! {
                    answer = call => answer,
                    // The client doesn't read this. Leaving is what counts.
                    () = context.ct.cancelled() => Err(CallError::Cancelled),
                };
                answer.map_err(|err| err.to_string())
            }
            RunsIn::Daemon => self.run_here(&request.name, &args).await,
        };
        let mut result = match answer {
            // Text goes as it is. As JSON, a file would be full of escapes.
            Ok(Value::String(text)) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Ok(value) => CallToolResult::success(vec![ContentBlock::text(value.to_string())]),
            // A tool error rather than a protocol error, so the client shows
            // the text to the user.
            Err(err) => CallToolResult::error(vec![ContentBlock::text(err)]),
        };
        result.content.extend(note.map(ContentBlock::text));
        Ok(result.into())
    }
}
