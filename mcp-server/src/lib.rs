//! Host-side MCP server for Bitburner.
//!
//! An MCP client (Claude Desktop, Claude Code, ...) spawns the binary and
//! speaks MCP over stdio. This half owns MCP: it answers the client by itself,
//! whether or not a game is running, and the game only executes tools.
//!
//! The game page can't listen for connections, so the in-game script dials out
//! to us over a websocket. `protocol` has the frames.

mod game;
mod listener;
mod mcp;
mod protocol;

use anyhow::{Context, Result};
use rmcp::ServiceExt;
use rmcp::service::ServerInitializeError;
use tokio::io::{AsyncRead, AsyncWrite};

use crate::mcp::McpServer;

pub use crate::game::Game;
pub use crate::listener::{accept, listen};

/// Serve MCP over a byte stream until the client closes it, running tools in
/// `game`.
///
/// Messages are newline-delimited JSON-RPC, as the MCP stdio transport
/// requires. Nothing else is written to `writer`.
pub async fn serve<R, W>(reader: R, writer: W, game: Game) -> Result<()>
where
    R: AsyncRead + Send + Unpin + 'static,
    W: AsyncWrite + Send + Unpin + 'static,
{
    let server = McpServer::new(game)?;
    let running = match server.serve((reader, writer)).await {
        Ok(running) => running,
        // The client left before its first request. That's a clean exit too.
        Err(ServerInitializeError::ConnectionClosed(_)) => return Ok(()),
        Err(err) => return Err(err).context("starting the MCP session"),
    };
    running.waiting().await.context("running the MCP session")?;
    Ok(())
}
