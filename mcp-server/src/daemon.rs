//! The daemon: one process that every session shares. It holds the port, the
//! game connection and all the MCP handling. Record 0003 has the why.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, duplex, split};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, watch};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{HeaderMap, HeaderValue, StatusCode};

use crate::catalog::Session;
use crate::frozen::Platform;
use crate::game::Game;
use crate::script::GameScript;
use crate::{game_link, install, mcp};

/// Where shims connect, with their `Session` as the query. The game connects at `/`.
pub(crate) const CLIENT_PATH: &str = "/client";
/// Every answer has the daemon's version in this, so that a newer shim knows to
/// replace it.
pub(crate) const VERSION_HEADER: &str = "bitburner-mcp-version";
/// Connecting here stops the daemon.
pub(crate) const STOP_PATH: &str = "/stop";

/// The pages the game runs in: the Steam build (seen from 3.0.1 on Linux),
/// then the web build. Any other web page could be posing as the game. That
/// includes `null`, which sandboxed frames on any site send.
const GAME_ORIGINS: [&str; 2] = ["file://", "https://bitburner-official.github.io"];

/// How long a new connection gets for the websocket handshake.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) type Socket = WebSocketStream<TcpStream>;

pub struct DaemonOptions {
    /// What to tell shims. Nothing is what 0.1.0-rc.1 says.
    pub version: Option<&'static str>,
    /// What the game should be running.
    pub script: GameScript,
    /// Where to keep what we have to remember.
    pub folder: PathBuf,
    /// How long a call may take before we stop waiting for it.
    pub call_timeout: Duration,
    /// How long after starting to wait for the game before saying it isn't
    /// connected. The game only looks for us every few seconds.
    pub game_grace: Duration,
    /// How long the game may show no sign of life before we call it frozen.
    pub silence: Duration,
    /// The same for calls that can wait for it to come back.
    pub long_silence: Duration,
    /// How long to stay around with no shim connected.
    pub idle_exit: Duration,
}

/// Who is connecting, going by the path.
#[derive(Clone)]
enum Peer {
    Game(Platform),
    Client(Session),
    Stop,
}

/// What stopping the daemon may cut off.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cut {
    Nothing,
    /// Only what can simply start again, like `watch`.
    Waits,
    /// Also what can change something, and then nobody knows if it did.
    Everything,
}

impl Cut {
    /// The query that says so.
    pub(crate) fn query(self) -> Option<&'static str> {
        match self {
            Self::Nothing => None,
            Self::Waits => Some("waits"),
            Self::Everything => Some("force"),
        }
    }

    /// Something we don't know cuts off nothing.
    fn from_query(query: Option<&str>) -> Self {
        [Self::Waits, Self::Everything]
            .into_iter()
            .find(|cut| query.is_some() && cut.query() == query)
            .unwrap_or(Self::Nothing)
    }
}

/// What every connection's task needs.
#[derive(Clone)]
struct Shared {
    version: Option<&'static str>,
    game: Game,
    script: GameScript,
    folder: PathBuf,
    clients: Arc<watch::Sender<usize>>,
    stop: Arc<Notify>,
}

/// Run the daemon on a bound listener. Returns when no shim has been
/// connected for `idle_exit`, or when it's told to stop.
pub async fn daemon(listener: TcpListener, options: DaemonOptions) -> Result<()> {
    let (clients, clients_seen) = watch::channel(0);
    let port = listener.local_addr()?.port();
    let shared = Shared {
        version: options.version,
        game: Game::new(&options, port),
        script: options.script,
        folder: options.folder,
        clients: Arc::new(clients),
        stop: Arc::new(Notify::new()),
    };
    let mut connections = JoinSet::new();
    tokio::select! {
        () = accept(&listener, &mut connections, &shared) => {}
        () = idle(clients_seen, options.idle_exit) => tracing::info!("no clients left, exiting"),
        () = shared.stop.notified() => tracing::info!("told to stop"),
    }
    // Free the port before anyone notices we're gone, so that a shim which
    // starts the next daemon finds the port free.
    drop(listener);
    connections.shutdown().await;
    Ok(())
}

/// Accept connections, forever.
async fn accept(listener: &TcpListener, connections: &mut JoinSet<()>, shared: &Shared) {
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, peer)) => {
                    let shared = shared.clone();
                    connections.spawn(async move {
                        match connection(stream, shared).await {
                            Ok(()) => tracing::info!(%peer, "disconnected"),
                            Err(err) => tracing::warn!(%peer, "connection failed: {err:#}"),
                        }
                    });
                }
                Err(err) => {
                    tracing::warn!(%err, "accepting a connection");
                    sleep(Duration::from_millis(100)).await;
                }
            },
            // Clear away finished connections.
            Some(_) = connections.join_next() => {}
        }
    }
}

async fn connection(stream: TcpStream, shared: Shared) -> Result<()> {
    let wants_script = timeout(HANDSHAKE_TIMEOUT, install::wants_script(&stream))
        .await
        .context("no request in time")??;
    if wants_script {
        let served = install::serve_script(stream, &shared.script, is_game);
        return timeout(HANDSHAKE_TIMEOUT, served)
            .await
            .context("nobody took the script in time")?;
    }

    let (socket, peer) = timeout(HANDSHAKE_TIMEOUT, handshake(stream, &shared))
        .await
        .context("no websocket handshake in time")??;
    match peer {
        Peer::Game(platform) => {
            game_link::run(socket, &shared.game, &shared.script, platform).await
        }
        Peer::Client(session) => {
            let _connected = ClientCount::add(shared.clients);
            tracing::info!(?session, "client connected");
            serve_client(socket, shared.game, session, shared.folder).await
        }
        Peer::Stop => {
            shared.stop.notify_one();
            // Stay connected until the daemon ends, which is how the other
            // side knows that it has.
            std::future::pending().await
        }
    }
}

/// Wait until there have been no clients for `after`.
async fn idle(mut clients: watch::Receiver<usize>, after: Duration) {
    loop {
        let _ = clients.wait_for(|count| *count == 0).await;
        if timeout(after, clients.wait_for(|count| *count > 0))
            .await
            .is_err()
        {
            return;
        }
    }
}

/// Counts a client for as long as it's held.
struct ClientCount(Arc<watch::Sender<usize>>);

impl ClientCount {
    fn add(clients: Arc<watch::Sender<usize>>) -> Self {
        clients.send_modify(|count| *count += 1);
        Self(clients)
    }
}

impl Drop for ClientCount {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count -= 1);
    }
}

/// Do the websocket handshake, turning away whoever shouldn't be here.
async fn handshake(stream: TcpStream, shared: &Shared) -> Result<(Socket, Peer)> {
    let found = Arc::new(Mutex::new(None));
    let slot = found.clone();
    let game = shared.game.clone();
    let version = shared.version.map(HeaderValue::from_static);
    let say_version = move |headers: &mut HeaderMap| {
        if let Some(version) = &version {
            headers.insert(VERSION_HEADER, version.clone());
        }
    };
    #[allow(clippy::result_large_err)] // The websocket crate's callback signature.
    let route = move |request: &Request, mut response: Response| match admit(request, &game) {
        Ok(peer) => {
            *slot.lock().unwrap_or_else(PoisonError::into_inner) = Some(peer);
            say_version(response.headers_mut());
            Ok(response)
        }
        Err(status) => {
            tracing::warn!(path = request.uri().path(), %status, "refusing a connection");
            let mut refusal = ErrorResponse::new(None);
            *refusal.status_mut() = status;
            say_version(refusal.headers_mut());
            Err(refusal)
        }
    };
    let socket = tokio_tungstenite::accept_hdr_async(stream, route)
        .await
        .context("websocket handshake")?;
    let peer = found.lock().unwrap_or_else(PoisonError::into_inner).take();
    Ok((socket, peer.context("handshake without a request")?))
}

/// Whether a web page is one the game runs in.
fn is_game(origin: &str) -> bool {
    GAME_ORIGINS.contains(&origin)
}

/// Browsers always send `Origin` and pages can't change it, so a request
/// without one comes from a local program. Shims never send one, and nothing
/// on a web page has any business being a client.
fn admit(request: &Request, game: &Game) -> Result<Peer, StatusCode> {
    let origin = request.headers().get("origin");
    match request.uri().path() {
        "/" if origin.is_none_or(|origin| origin.to_str().is_ok_and(is_game)) => {
            Ok(Peer::Game(match origin.map(HeaderValue::as_bytes) {
                Some(b"file://") => Platform::Steam,
                Some(_) => Platform::Browser,
                None => Platform::Unknown,
            }))
        }
        CLIENT_PATH if origin.is_none() => match request.uri().query() {
            None => Ok(Peer::Client(Session::default())),
            Some(query) => Session::from_query(query)
                .map(Peer::Client)
                .map_err(|_| StatusCode::BAD_REQUEST),
        },
        STOP_PATH if origin.is_none() => {
            if game.is_busy(Cut::from_query(request.uri().query())) {
                return Err(StatusCode::CONFLICT);
            }
            Ok(Peer::Stop)
        }
        "/" | CLIENT_PATH | STOP_PATH => Err(StatusCode::FORBIDDEN),
        _ => Err(StatusCode::NOT_FOUND),
    }
}

/// Speak MCP with one shim, one JSON-RPC message per text frame.
async fn serve_client(socket: Socket, game: Game, session: Session, folder: PathBuf) -> Result<()> {
    let (ours, theirs) = duplex(64 * 1024);
    let (reader, writer) = split(theirs);
    let (from_mcp, mut to_mcp) = split(ours);
    let (mut sink, mut source) = socket.split();

    let incoming = async {
        while let Some(message) = source.next().await {
            if let Message::Text(text) = message? {
                to_mcp.write_all(text.as_bytes()).await?;
                to_mcp.write_all(b"\n").await?;
            }
        }
        anyhow::Ok(())
    };
    let outgoing = async {
        let mut lines = BufReader::new(from_mcp).lines();
        while let Some(line) = lines.next_line().await? {
            sink.send(Message::text(line)).await?;
        }
        anyhow::Ok(())
    };
    tokio::select! {
        ended = incoming => ended,
        ended = outgoing => ended,
        ended = mcp::serve(reader, writer, game, session, folder) => ended,
    }
}
