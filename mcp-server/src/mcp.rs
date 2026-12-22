//! The MCP side: what the client can see and call.

use anyhow::{Context, Result};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ErrorData,
    Implementation, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
    ServerNotification, SubscriptionFilter, ToolListChangedNotification,
};
use rmcp::service::{RequestContext, ServerInitializeError, SubscriptionContext};
use rmcp::{RoleServer, ServerHandler, ServiceExt};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::catalog::{Catalog, Tier};
use crate::game::Game;

/// Serve MCP over a byte stream until the client closes it, running
/// the tools of `tier` in `game`. Messages are newline-delimited JSON-RPC.
pub(crate) async fn serve<R, W>(reader: R, writer: W, game: Game, tier: Tier) -> Result<()>
where
    R: AsyncRead + Send + Unpin + 'static,
    W: AsyncWrite + Send + Unpin + 'static,
{
    let catalog = Catalog::load(tier)?;
    let running = match (McpServer { catalog, game }).serve((reader, writer)).await {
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
}

impl ServerHandler for McpServer {
    fn get_info(&self) -> ServerConfig {
        let capabilities = ServerCapabilities::builder()
            .enable_tools()
            .enable_tool_list_changed()
            .build();
        ServerConfig::new(capabilities).with_server_info(Implementation::new(
            env!("CARGO_PKG_NAME"),
            env!("CARGO_PKG_VERSION"),
        ))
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
        _context: RequestContext<RoleServer>,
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
        let args = Value::Object(args);
        let result = match self.game.call(&request.name, args).await {
            // Text goes as it is. As JSON, a file would be full of escapes.
            Ok(Value::String(text)) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Ok(value) => CallToolResult::success(vec![ContentBlock::text(value.to_string())]),
            // A tool error rather than a protocol error, so the client shows
            // the text to the user.
            Err(err) => CallToolResult::error(vec![ContentBlock::text(err.to_string())]),
        };
        Ok(result.into())
    }
}
