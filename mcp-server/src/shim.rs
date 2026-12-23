//! What an MCP client starts: a relay between its stdio and the daemon.
//!
//! A change here only reaches a session when it restarts, so keep this small
//! and put behaviour in the daemon.

use std::collections::HashMap;
use std::fmt;
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use semver::Version;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::tungstenite::http::{HeaderMap, StatusCode};
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

use crate::catalog::Session;
use crate::daemon::{CLIENT_PATH, Cut, STOP_PATH, VERSION_HEADER};

/// How long a daemon gets to come up after we start it.
const START_TIMEOUT: Duration = Duration::from_secs(10);

/// How long a daemon gets to exit after we tell it to.
const STOP_TIMEOUT: Duration = Duration::from_secs(5);

/// Pause between attempts to reach a daemon that's starting, and before
/// looking for a new one, so that a daemon that keeps dying can't make us spin.
const RETRY: Duration = Duration::from_millis(50);

/// Pause before looking again whether a daemon is still busy.
const BUSY_RETRY: Duration = Duration::from_millis(200);

/// How often we replace an older daemon before we make do with it. Another
/// session can start one each time.
const MAX_REPLACED: usize = 3;

const RESTARTED: &str = "The MCP server restarted while this was running, so it may or may not \
                         have finished. If it only reads or watches, run it again now. If it can \
                         change something, tell the player, and don't run it again unless they \
                         ask.";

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
                // The daemon first, or a call could go to one that's already gone.
                biased;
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

/// A daemon that answered.
struct Found {
    /// Nothing if it's older and doesn't understand what we asked for.
    socket: Option<Socket>,
    older: bool,
}

/// Why `stop` didn't.
#[derive(Debug)]
struct Busy;

impl fmt::Display for Busy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(
            "a session is in the middle of something in the game, and if this cut it off, nobody \
             would know whether it happened. Try again later, or add --force",
        )
    }
}

impl std::error::Error for Busy {}

/// Connect to the daemon, starting one if nothing is listening. One that's older
/// than us gets replaced, unless that would cut a session off.
async fn connect(addr: &str, path: &str, start_daemon: &impl Fn() -> Result<()>) -> Result<Socket> {
    let mut started = false;
    let mut replaced = 0;
    let mut deadline = Instant::now() + START_TIMEOUT;
    loop {
        match try_connect(addr, path).await? {
            Some(Found {
                socket: Some(socket),
                older,
            }) if !older || replaced == MAX_REPLACED => return Ok(socket),
            Some(Found { socket, .. }) => {
                ensure!(replaced < MAX_REPLACED, "an older daemon keeps {addr}");
                match (stop(addr, Cut::Nothing).await, socket) {
                    (Ok(()), _) => {}
                    // It'll do, and the next session tries again.
                    (Err(err), Some(socket)) if err.is::<Busy>() => return Ok(socket),
                    (Err(err), _) => return Err(err.context("replacing an older daemon")),
                }
                // At once, because the sessions that just lost it start one too,
                // and theirs may be the older one again.
                start_daemon().context("starting the daemon")?;
                started = true;
                replaced += 1;
                deadline = Instant::now() + START_TIMEOUT;
            }
            None if !started => {
                start_daemon().context("starting the daemon")?;
                started = true;
            }
            None => {}
        }
        ensure!(
            Instant::now() < deadline,
            "started a daemon, but it isn't answering on {addr}"
        );
        sleep(RETRY).await;
    }
}

/// `None` means that nobody is listening, or that whoever was just went away.
async fn try_connect(addr: &str, path: &str) -> Result<Option<Found>> {
    match timeout(START_TIMEOUT, connect_async(format!("ws://{addr}{path}"))).await {
        Ok(Ok((socket, response))) => Ok(Some(Found {
            socket: Some(socket),
            older: is_older(response.headers()),
        })),
        Ok(Err(Error::Http(response))) if response.status() == StatusCode::CONFLICT => {
            Err(Busy.into())
        }
        Ok(Err(Error::Http(response)))
            if response.status() == StatusCode::BAD_REQUEST && is_older(response.headers()) =>
        {
            Ok(Some(Found {
                socket: None,
                older: true,
            }))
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

/// Whether a daemon that answered with these is older than us. Up to 0.1.0-rc.1
/// they didn't say.
fn is_older(headers: &HeaderMap) -> bool {
    let version = headers
        .get(VERSION_HEADER)
        .and_then(|version| Version::parse(version.to_str().ok()?).ok());
    let ours = Version::parse(crate::VERSION).expect("build.rs makes it");
    version.is_none_or(|version| version < ours)
}

/// Stop the daemon once that only cuts off what can simply start again. What
/// changes something is usually done in seconds, so this waits `patience` for it.
pub async fn stop_between_changes(addr: &str, patience: Duration) -> Result<()> {
    let deadline = Instant::now() + patience;
    loop {
        match stop(addr, Cut::Waits).await {
            Err(err) if err.is::<Busy>() && Instant::now() < deadline => {
                sleep(BUSY_RETRY).await;
            }
            done => return done,
        }
    }
}

/// Ask the daemon at `addr` to exit, and wait until it has. Does nothing if
/// there isn't one. It refuses while a slow call is running, unless `force`.
pub async fn stop(addr: &str, cut: Cut) -> Result<()> {
    let path = match cut.query() {
        Some(query) => format!("{STOP_PATH}?{query}"),
        None => STOP_PATH.to_owned(),
    };
    let Some(Found {
        socket: Some(mut daemon),
        ..
    }) = try_connect(addr, &path).await?
    else {
        return Ok(());
    };
    timeout(STOP_TIMEOUT, async {
        while let Some(Ok(_)) = daemon.next().await {}
    })
    .await
    .context("the daemon didn't exit")
}
