//! What an MCP client starts: a relay between its stdio and the daemon.
//!
//! A change here only reaches a session when it restarts, so keep this small
//! and put behaviour in the daemon.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

use crate::catalog::Session;
use crate::daemon::{CLIENT_PATH, FORCE, STOP_PATH};

/// How long a daemon gets to come up after we start it.
const START_TIMEOUT: Duration = Duration::from_secs(10);

/// How long a daemon gets to exit after we tell it to.
const STOP_TIMEOUT: Duration = Duration::from_secs(5);

/// Pause between attempts to reach a daemon that's starting, and before
/// looking for a new one, so that a daemon that keeps dying can't make us spin.
const RETRY: Duration = Duration::from_millis(50);

const RESTARTED: &str = "The MCP server restarted while this was running, so it may or may not \
                         have finished. Tell the player, and don't run it again unless they ask.";

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// The little we need to know about a message.
#[derive(Deserialize)]
struct Envelope {
    id: Option<Value>,
    method: Option<String>,
}

/// Requests the daemon hasn't answered: id to method.
type Open = HashMap<Value, String>;

/// Pass a client's messages to the daemon at `addr`, which gives it what
/// `session` allows, calling `start_daemon` when there isn't one. Returns when the client hangs up.
///
/// If the daemon goes away, open requests fail and a new daemon takes over.
/// That only works for a client that doesn't use the `initialize` handshake,
/// because the new daemon never saw it. For one that does, this returns.
pub async fn shim<R, W>(
    reader: R,
    mut writer: W,
    addr: &str,
    session: Session,
    start_daemon: impl Fn() -> Result<()>,
) -> Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let path = format!("{CLIENT_PATH}?{}", session.to_query()?);
    let mut from_client = BufReader::new(reader).lines();
    let mut open = Open::new();
    let mut handshake = false;
    loop {
        let mut daemon = connect(addr, &path, &start_daemon).await?;
        loop {
            tokio::select! {
                line = from_client.next_line() => {
                    let Some(line) = line.context("reading from the client")? else {
                        let _ = daemon.close(None).await;
                        return Ok(());
                    };
                    if let Ok(Envelope { id, method: Some(method) }) = serde_json::from_str(&line) {
                        handshake |= method == "initialize";
                        if let Some(id) = id {
                            open.insert(id, method);
                        }
                    }
                    if daemon.send(Message::text(line)).await.is_err() {
                        break;
                    }
                }
                message = daemon.next() => match message {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(Envelope { id: Some(id), method: None }) = serde_json::from_str(&text) {
                            open.remove(&id);
                        }
                        write_line(&mut writer, &text).await?;
                    }
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => {}
                },
            }
        }
        for (id, method) in open.drain() {
            write_line(&mut writer, &failure(id, &method).to_string()).await?;
        }
        if handshake {
            return Ok(());
        }
        sleep(RETRY).await;
    }
}

/// The answer to a request that was open when the daemon went away. For a tool
/// call it's a tool error, because clients show those and hide protocol errors.
fn failure(id: Value, method: &str) -> Value {
    if method == "tools/call" {
        let content = json!([{"type": "text", "text": RESTARTED}]);
        let result = json!({"resultType": "complete", "content": content, "isError": true});
        json!({"jsonrpc": "2.0", "id": id, "result": result})
    } else {
        let error = json!({"code": -32603, "message": "The MCP server restarted."});
        json!({"jsonrpc": "2.0", "id": id, "error": error})
    }
}

async fn write_line(writer: &mut (impl AsyncWrite + Unpin), line: &str) -> Result<()> {
    writer
        .write_all(format!("{line}\n").as_bytes())
        .await
        .context("writing to the client")?;
    writer.flush().await.context("writing to the client")
}

/// Connect to the daemon, starting one if nothing is listening.
async fn connect(addr: &str, path: &str, start_daemon: &impl Fn() -> Result<()>) -> Result<Socket> {
    if let Some(socket) = try_connect(addr, path).await? {
        return Ok(socket);
    }
    start_daemon().context("starting the daemon")?;
    let deadline = Instant::now() + START_TIMEOUT;
    while Instant::now() < deadline {
        sleep(RETRY).await;
        if let Some(socket) = try_connect(addr, path).await? {
            return Ok(socket);
        }
    }
    bail!("started a daemon, but it isn't answering on {addr}")
}

/// `None` means that nobody is listening, or that whoever was just went away.
async fn try_connect(addr: &str, path: &str) -> Result<Option<Socket>> {
    match timeout(START_TIMEOUT, connect_async(format!("ws://{addr}{path}"))).await {
        Ok(Ok((socket, _))) => Ok(Some(socket)),
        Ok(Err(Error::Http(response))) if response.status() == StatusCode::CONFLICT => {
            bail!(
                "a session is in the middle of `watch` or `wait_until`, and this would cut it off. \
                 Try again later, or add --force"
            )
        }
        Ok(Err(Error::Http(response))) => {
            bail!("{addr} refused us with {}", response.status())
        }
        Ok(Err(err)) => {
            tracing::debug!(%err, "no daemon");
            Ok(None)
        }
        Err(_) => bail!("whatever has {addr} isn't our daemon"),
    }
}

/// Ask the daemon at `addr` to exit, and wait until it has. Does nothing if
/// there isn't one. It refuses while a slow call is running, unless `force`.
pub async fn stop(addr: &str, force: bool) -> Result<()> {
    let path = if force {
        format!("{STOP_PATH}?{FORCE}")
    } else {
        STOP_PATH.to_owned()
    };
    let Some(mut daemon) = try_connect(addr, &path).await? else {
        return Ok(());
    };
    timeout(STOP_TIMEOUT, async {
        while let Some(Ok(_)) = daemon.next().await {}
    })
    .await
    .context("the daemon didn't exit")
}
