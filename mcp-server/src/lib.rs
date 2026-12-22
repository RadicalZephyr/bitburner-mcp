//! Host-side MCP server for Bitburner.
//!
//! An MCP client (Claude Desktop, Claude Code, ...) spawns the binary and
//! speaks MCP over stdio. This half owns MCP: it answers the client by itself,
//! whether or not a game is running, and the game only executes tools.
//!
//! The game can't be reached yet. Until the websocket and its protocol land,
//! every tool call gets the "not connected" answer.

mod mcp;

use anyhow::{Context, Result};
use rmcp::ServiceExt;
use rmcp::service::ServerInitializeError;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::mcp::McpServer;

/// Serve MCP over a byte stream until the client closes it.
///
/// Messages are newline-delimited JSON-RPC, as the MCP stdio transport
/// requires. Nothing else is written to `writer`.
pub async fn serve<R, W>(reader: R, writer: W) -> Result<()>
where
    R: AsyncRead + Send + Unpin + 'static,
    W: AsyncWrite + Send + Unpin + 'static,
{
    let server = McpServer::new()?;
    let running = match server.serve((reader, writer)).await {
        Ok(running) => running,
        // The client left before its first request. That's a clean exit too.
        Err(ServerInitializeError::ConnectionClosed(_)) => return Ok(()),
        Err(err) => return Err(err).context("starting the MCP session"),
    };
    running.waiting().await.context("running the MCP session")?;
    Ok(())
}
