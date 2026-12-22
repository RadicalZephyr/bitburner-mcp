//! The websocket to the game, from `hello` to close.

use std::time::Duration;

use anyhow::{Context, Result, bail};
use futures_util::{SinkExt, StreamExt};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;

use crate::daemon::Socket;
use crate::game::Game;
use crate::protocol::{FromGame, ToGame};

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// How long a new connection gets to say `hello`.
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);

/// How long the game gets to close its side after we close ours.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(1);

/// Run one game's connection until it closes.
pub(crate) async fn run(mut socket: Socket, game: &Game) -> Result<()> {
    let version = timeout(HELLO_TIMEOUT, hello(&mut socket))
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

/// Read the game's `hello` and return its version.
async fn hello(socket: &mut Socket) -> Result<String> {
    while let Some(message) = socket.next().await {
        if let Message::Text(text) = message? {
            return match serde_json::from_str(&text) {
                Ok(FromGame::Hello { version }) => Ok(version),
                _ => bail!("expected hello, got {text}"),
            };
        }
    }
    bail!("closed before hello")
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
