//! How `mcp.js` gets into a game for the first time: the game downloads it from
//! the daemon with its own `wget`. After that it updates itself.

use anyhow::{Context, Result, bail, ensure};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::{Duration, sleep};

use crate::script::GameScript;

/// The port when nobody asks for another, which the game and the shims both
/// dial. The Remote File API's is 12525, and this is the next one up.
/// `DEFAULT_URL` in `ingame/src/main.ts` has to be the same.
pub const DEFAULT_PORT: u16 = 12526;

/// How a request for the script starts. Everything else is a websocket.
const REQUEST: &[u8] = b"GET /mcp.js ";

/// More than any browser sends.
const MAX_HEAD: u64 = 16 * 1024;

/// What the player types in the game's terminal. They're separate because the
/// game doesn't wait for a download before it starts the next command.
pub(crate) fn commands(port: u16) -> String {
    format!(
        "wget http://localhost:{port}/mcp.js mcp/mcp.js\n{}",
        run_command(port)
    )
}

/// The second of them, for a game that has the script already.
pub(crate) fn run_command(port: u16) -> String {
    if port == DEFAULT_PORT {
        "run mcp/mcp.js".to_owned()
    } else {
        format!("run mcp/mcp.js ws://localhost:{port}")
    }
}

/// Whether a new connection wants the script, without reading anything.
pub(crate) async fn wants_script(stream: &TcpStream) -> Result<bool> {
    let mut start = [0; REQUEST.len()];
    loop {
        let len = stream.peek(&mut start).await?;
        ensure!(len > 0, "closed without a request");
        if len == start.len() || start[..len] != REQUEST[..len] {
            return Ok(start == REQUEST);
        }
        // Only part of it is here, and that will look the same until more is.
        sleep(Duration::from_millis(5)).await;
    }
}

/// Answer a request for the script. `allowed` says whether a web page from some
/// origin may have it.
pub(crate) async fn serve_script(
    stream: TcpStream,
    script: &GameScript,
    allowed: impl Fn(&str) -> bool,
) -> Result<()> {
    let mut stream = BufReader::new(stream);
    let origin = origin(&mut stream).await?;
    let (status, cors, body) = match &origin {
        // Not a web page, or the Steam build, which doesn't say.
        None => ("200 OK", String::new(), script.source()),
        Some(origin) if allowed(origin) => {
            let cors = format!("Access-Control-Allow-Origin: {origin}\r\n");
            ("200 OK", cors, script.source())
        }
        Some(origin) => {
            tracing::warn!(origin, "refusing a page the game script");
            ("403 Forbidden", String::new(), "")
        }
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/javascript; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nVary: Origin\r\n{cors}\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.shutdown().await?;
    tracing::info!(status, "served the game script");
    Ok(())
}

/// Read the rest of the request, and return its `Origin`.
async fn origin(stream: &mut BufReader<TcpStream>) -> Result<Option<String>> {
    let mut origin = None;
    let mut head = stream.take(MAX_HEAD);
    loop {
        let mut line = String::new();
        let len = head.read_line(&mut line).await.context("the request")?;
        if len == 0 {
            bail!("the request has no end");
        }
        let line = line.trim_end();
        if line.is_empty() {
            return Ok(origin);
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("origin")
        {
            origin = Some(value.trim().to_owned());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_finds_the_default_port_by_itself() {
        assert_eq!(
            commands(DEFAULT_PORT),
            "wget http://localhost:12526/mcp.js mcp/mcp.js\nrun mcp/mcp.js"
        );
        let main = include_str!("../../ingame/src/main.ts");
        assert!(main.contains(&format!("DEFAULT_URL = 'ws://localhost:{DEFAULT_PORT}'")));
    }
}
