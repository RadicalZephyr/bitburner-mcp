//! Runs the MCP server over stdio. stdout carries only JSON-RPC, so logs go
//! to stderr.

use std::time::Duration;

use bitburner_mcp::Game;

/// Address the game dials. Override with `BITBURNER_MCP_BIND`. The Remote
/// File API convention is 12525; this is the next port up.
const DEFAULT_BIND: &str = "127.0.0.1:12526";

const CALL_TIMEOUT: Duration = Duration::from_secs(30);

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .init();

    let bind = std::env::var("BITBURNER_MCP_BIND").unwrap_or_else(|_| DEFAULT_BIND.to_owned());
    let game = Game::new(CALL_TIMEOUT);
    tokio::select! {
        served = bitburner_mcp::serve(tokio::io::stdin(), tokio::io::stdout(), game.clone()) => served,
        listened = bitburner_mcp::listen(&bind, game) => listened,
    }
}
