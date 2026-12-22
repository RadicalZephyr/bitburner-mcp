//! Runs the MCP server over stdio. stdout carries only JSON-RPC, so logs go
//! to stderr.

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .init();

    bitburner_mcp::serve(tokio::io::stdin(), tokio::io::stdout()).await
}
