//! The websocket the game dials.

use std::io::ErrorKind;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use futures_util::{SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;

use crate::game::Game;
use crate::protocol::{FromGame, ToGame};

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The pages the game runs in: the Steam build (seen from 3.0.1 on Linux),
/// then the web build. Any other web page could be posing as the game. That
/// includes `null`, which sandboxed frames on any site send.
const ALLOWED_ORIGINS: [&str; 2] = ["file://", "https://bitburner-official.github.io"];

/// Pause between attempts to bind a port another process holds.
const BIND_RETRY: Duration = Duration::from_secs(1);

/// How long a new connection gets for the websocket handshake and `hello`.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);

/// How long the game gets to close its side after we close ours.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(1);

type Socket = WebSocketStream<TcpStream>;

/// Bind, retrying while another process has the port, then accept games.
/// Only returns if the address can't be bound at all.
pub async fn listen(bind: &str, game: Game) -> Result<()> {
    let mut port_taken = false;
    let listener = loop {
        match TcpListener::bind(bind).await {
            Ok(listener) => break listener,
            Err(err) if err.kind() == ErrorKind::AddrInUse => {
                if !port_taken {
                    tracing::warn!(%bind, "port taken, retrying until it's free");
                    game.port_taken();
                    port_taken = true;
                }
                sleep(BIND_RETRY).await;
            }
            Err(err) => return Err(err).with_context(|| format!("binding {bind}")),
        }
    };
    game.port_bound();
    tracing::info!(%bind, "listening for the game");
    accept(listener, game).await;
    Ok(())
}

/// Accept games on a bound listener, forever.
pub async fn accept(listener: TcpListener, game: Game) {
    loop {
        match listener.accept().await {
            Ok((stream, peer)) => {
                let game = game.clone();
                tokio::spawn(async move {
                    match run(stream, &game).await {
                        Ok(()) => tracing::info!(%peer, "game disconnected"),
                        Err(err) => tracing::warn!(%peer, "game connection failed: {err:#}"),
                    }
                });
            }
            Err(err) => {
                tracing::warn!(%err, "accepting a connection");
                sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

/// One game's connection, from handshake to close.
async fn run(stream: TcpStream, game: &Game) -> Result<()> {
    let (mut socket, version) = timeout(HELLO_TIMEOUT, open(stream))
        .await
        .context("no hello in time")??;

    if version != VERSION {
        tracing::warn!(%version, ours = VERSION, "game script is a different version");
        game.saw_outdated();
        send(&mut socket, &ToGame::Outdated { version: VERSION }).await?;
        close(socket).await;
        return Ok(());
    }

    let (connection_id, mut frames) = game.connect();
    tracing::info!("game connected");
    let ended = loop {
        tokio::select! {
            frame = frames.recv() => match frame {
                Some(frame) => if let Err(err) = send(&mut socket, &frame).await {
                    break Err(err);
                },
                // Replaced: the sender is gone and `replaced` has been sent.
                None => {
                    close(socket).await;
                    return Ok(());
                }
            },
            message = socket.next() => match message {
                Some(Ok(Message::Text(text))) => receive(game, connection_id, &text),
                Some(Ok(Message::Close(_))) | None => break Ok(()),
                Some(Ok(_)) => {}
                Some(Err(err)) => break Err(err.into()),
            },
        }
    };
    game.disconnect(connection_id);
    ended
}

/// Do the websocket handshake and read the game's `hello`.
async fn open(stream: TcpStream) -> Result<(Socket, String)> {
    let mut socket = tokio_tungstenite::accept_hdr_async(stream, check_origin)
        .await
        .context("websocket handshake")?;
    while let Some(message) = socket.next().await {
        if let Message::Text(text) = message? {
            return match serde_json::from_str(&text) {
                Ok(FromGame::Hello { version }) => Ok((socket, version)),
                _ => bail!("expected hello, got {text}"),
            };
        }
    }
    bail!("closed before hello")
}

/// Browsers always send `Origin` and pages can't change it. A request without
/// one comes from a local program, which could do worse than pose as the game.
#[allow(clippy::result_large_err)] // The websocket crate's callback signature.
fn check_origin(request: &Request, response: Response) -> Result<Response, ErrorResponse> {
    match request.headers().get("origin") {
        Some(origin) if !ALLOWED_ORIGINS.iter().any(|allowed| origin == allowed) => {
            tracing::warn!(?origin, "refusing a page that isn't the game");
            let mut refusal = ErrorResponse::new(None);
            *refusal.status_mut() = StatusCode::FORBIDDEN;
            Err(refusal)
        }
        _ => Ok(response),
    }
}

fn receive(game: &Game, connection_id: u64, text: &str) {
    match serde_json::from_str(text) {
        Ok(FromGame::Result { id, value }) => game.answer(connection_id, id, Ok(value)),
        Ok(FromGame::Error { id, code, message }) => {
            tracing::warn!(id, code, message, "tool failed in the game");
            game.answer(connection_id, id, Err(message));
        }
        Ok(FromGame::Hello { .. }) => tracing::warn!("ignoring a second hello"),
        Err(err) => tracing::warn!(%err, "ignoring a frame we can't read"),
    }
}

async fn send(socket: &mut Socket, frame: &ToGame) -> Result<()> {
    let text = serde_json::to_string(frame)?;
    socket.send(Message::text(text)).await?;
    Ok(())
}

/// Close, then read until the game has closed too. Dropping the socket with
/// unread data would reset it, and the game could lose our last frame.
async fn close(mut socket: Socket) {
    let _ = timeout(CLOSE_TIMEOUT, async {
        let _ = socket.close(None).await;
        while let Some(Ok(_)) = socket.next().await {}
    })
    .await;
}
