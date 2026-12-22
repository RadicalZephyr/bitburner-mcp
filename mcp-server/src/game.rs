//! Which game is connected, and calls to it.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::time::{Instant, timeout, timeout_at};

use crate::protocol::ToGame;

/// What the game made of a call: a value, or an error message for the player.
pub(crate) type Answer = Result<Value, String>;

/// Handle to whichever game is connected, if any. Cheap to clone.
#[derive(Clone)]
pub(crate) struct Game {
    call_timeout: Duration,
    /// Until then, a call waits for the game instead of failing.
    grace_ends: Instant,
    /// Notified when a game connects, whatever its version.
    arrival: Arc<Notify>,
    state: Arc<Mutex<State>>,
}

struct State {
    status: Status,
    /// Used for call ids and connection ids, so neither is ever reused.
    next_id: u64,
}

enum Status {
    Disconnected,
    /// The last game to connect was a different version.
    Outdated,
    Connected(Connection),
}

struct Connection {
    id: u64,
    to_game: mpsc::UnboundedSender<ToGame>,
    /// Calls waiting for an answer. Dropping the connection drops these,
    /// which is how the callers find out the game went away.
    pending: HashMap<u64, oneshot::Sender<Answer>>,
}

/// Why a call has no result. A model reads the text, so it says who has to act:
/// one that thinks the job is its own goes off troubleshooting.
#[derive(Debug)]
pub(crate) enum CallError {
    NotConnected,
    Outdated,
    Dropped { tool: String },
    TimedOut { tool: String, after: Duration },
    Failed(String),
}

impl fmt::Display for CallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotConnected => f.write_str(
                "Bitburner isn't connected. Ask the player to open the game and run `mcp/mcp.js` \
                 in its terminal. Only they can do that, so don't troubleshoot or retry: tell \
                 them, and wait until they say it's running.",
            ),
            Self::Outdated => f.write_str(
                "The `mcp/mcp.js` in the game is a different version from this MCP server. \
                 Ask the player to update it and run it again. Only they can do that, so don't \
                 troubleshoot or retry: tell them, and wait until they say it's done.",
            ),
            Self::Dropped { tool } => write!(
                f,
                "The game disconnected while running `{tool}`, which may or may not have finished. \
                 Tell the player, and don't run it again unless they ask."
            ),
            Self::TimedOut { tool, after } => write!(
                f,
                "The game is still busy after {} seconds, and `{tool}` hasn't answered. It may \
                 still finish. Tell the player, and don't run it again unless they ask. If the \
                 game stays stuck, they can kill `mcp/mcp.js` and run it again.",
                after.as_secs()
            ),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

impl Game {
    /// `call_timeout` is how long a call may take before we stop waiting, and
    /// `grace` how long from now calls wait for a game to connect.
    pub(crate) fn new(call_timeout: Duration, grace: Duration) -> Self {
        Self {
            call_timeout,
            grace_ends: Instant::now() + grace,
            arrival: Arc::new(Notify::new()),
            state: Arc::new(Mutex::new(State {
                status: Status::Disconnected,
                next_id: 1,
            })),
        }
    }

    /// Run a tool in the game. Never retried, because a call that failed may
    /// still have happened.
    pub(crate) async fn call(&self, tool: &str, args: Value) -> Result<Value, CallError> {
        let (id, answer) = self.start_call_in_grace(tool, args).await?;
        match timeout(self.call_timeout, answer).await {
            Ok(Ok(answer)) => answer.map_err(CallError::Failed),
            Ok(Err(_)) => Err(CallError::Dropped {
                tool: tool.to_owned(),
            }),
            Err(_) => {
                if let Status::Connected(connection) = &mut self.lock().status {
                    connection.pending.remove(&id);
                }
                Err(CallError::TimedOut {
                    tool: tool.to_owned(),
                    after: self.call_timeout,
                })
            }
        }
    }

    /// Start a call, waiting for a game first if the grace period isn't over.
    async fn start_call_in_grace(
        &self,
        tool: &str,
        args: Value,
    ) -> Result<(u64, oneshot::Receiver<Answer>), CallError> {
        loop {
            // Listen before looking, or a game could arrive in between.
            let mut arrival = std::pin::pin!(self.arrival.notified());
            arrival.as_mut().enable();
            match self.start_call(tool, args.clone()) {
                Err(CallError::NotConnected) if Instant::now() < self.grace_ends => {
                    let _ = timeout_at(self.grace_ends, arrival).await;
                }
                started => return started,
            }
        }
    }

    fn start_call(
        &self,
        tool: &str,
        args: Value,
    ) -> Result<(u64, oneshot::Receiver<Answer>), CallError> {
        let mut state = self.lock();
        let id = state.take_id();
        let connection = match &mut state.status {
            Status::Connected(connection) => connection,
            Status::Disconnected => return Err(CallError::NotConnected),
            Status::Outdated => return Err(CallError::Outdated),
        };
        let (tx, rx) = oneshot::channel();
        connection.pending.insert(id, tx);
        // This only fails if the connection's task just ended. It then drops
        // `pending`, so the caller still hears about it.
        let _ = connection.to_game.send(ToGame::Call {
            id,
            tool: tool.to_owned(),
            args,
        });
        Ok((id, rx))
    }

    /// Make a game that said the right `hello` the current one. Returns its
    /// connection id and the frames to send it, starting with `welcome`.
    pub(crate) fn connect(&self) -> (u64, mpsc::UnboundedReceiver<ToGame>) {
        let (to_game, frames) = mpsc::unbounded_channel();
        let _ = to_game.send(ToGame::Welcome);
        let mut state = self.lock();
        let id = state.take_id();
        let connection = Connection {
            id,
            to_game,
            pending: HashMap::new(),
        };
        if let Status::Connected(old) =
            std::mem::replace(&mut state.status, Status::Connected(connection))
        {
            let _ = old.to_game.send(ToGame::Replaced);
        }
        self.arrival.notify_waiters();
        (id, frames)
    }

    /// Forget a connection, unless a newer game already took its place.
    pub(crate) fn disconnect(&self, connection_id: u64) {
        let mut state = self.lock();
        if matches!(&state.status, Status::Connected(c) if c.id == connection_id) {
            state.status = Status::Disconnected;
        }
    }

    /// Hand an answer to whoever is waiting for it. Late answers, and answers
    /// from a game that was replaced, are dropped.
    pub(crate) fn answer(&self, connection_id: u64, id: u64, answer: Answer) {
        let mut state = self.lock();
        let waiting = match &mut state.status {
            Status::Connected(c) if c.id == connection_id => c.pending.remove(&id),
            _ => None,
        };
        match waiting {
            Some(waiting) => drop(waiting.send(answer)),
            None => tracing::debug!(id, "dropping an answer nobody is waiting for"),
        }
    }

    /// Note that a game of another version tried to connect. A working game
    /// stays connected.
    pub(crate) fn saw_outdated(&self) {
        let mut state = self.lock();
        if !matches!(state.status, Status::Connected(_)) {
            state.status = Status::Outdated;
        }
        self.arrival.notify_waiters();
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl State {
    fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }
}
