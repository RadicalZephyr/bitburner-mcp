//! Which game is connected, and calls to it.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::time::{Instant, timeout, timeout_at};

use crate::daemon::Cut;
use crate::install;
use crate::protocol::ToGame;
use crate::script::GameScript;

/// How long a call waits for an update that's under way. The game gives the new
/// script 10 seconds to connect.
const UPDATE_WAIT: Duration = Duration::from_secs(15);

/// What the game made of a call: a value, or an error message for the player.
pub(crate) type Answer = Result<Value, CallError>;

/// Handle to whichever game is connected, if any. Cheap to clone.
#[derive(Clone)]
pub(crate) struct Game {
    call_timeout: Duration,
    /// Until then, a call waits for the game instead of failing.
    grace_ends: Instant,
    /// Notified whenever a call that had to wait should look again.
    arrival: Arc<Notify>,
    /// Whether the connected game, or the last one, says that its player has
    /// finished a BitNode.
    late_game: Arc<watch::Sender<bool>>,
    state: Arc<Mutex<State>>,
}

struct State {
    status: Status,
    /// A game that's replacing its script with ours. The status can say there's
    /// another one that works.
    updating: Option<Updating>,
    /// Used for call ids and connection ids, so neither is ever reused.
    next_id: u64,
    /// How many calls are running that only wait for something.
    waits: usize,
    /// How many calls are running that can change something. If one is cut off,
    /// nobody knows whether it happened.
    changes: usize,
    /// Where the game finds us.
    port: u16,
}

/// What a call is like, going by its tool.
#[derive(Default)]
pub(crate) struct Kind {
    /// Time it gets on top of the usual.
    pub(crate) extra: Duration,
    /// Nothing is lost when it's cut off: it can just run again.
    pub(crate) only_reads: bool,
}

/// Counts a call, or several that belong together, for as long as it's running, if stopping should care.
pub(crate) struct Running<'a> {
    game: &'a Game,
    counter: Option<fn(&mut State) -> &mut usize>,
}

impl<'a> Running<'a> {
    fn new(game: &'a Game, only_reads: bool, extra: Duration) -> Self {
        let counter: Option<fn(&mut State) -> &mut usize> = if !only_reads {
            Some(|state| &mut state.changes)
        } else if extra > Duration::ZERO {
            Some(|state| &mut state.waits)
        } else {
            None
        };
        if let Some(counter) = counter {
            *counter(&mut game.lock()) += 1;
        }
        Self { game, counter }
    }
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Some(counter) = self.counter {
            *counter(&mut self.game.lock()) -= 1;
        }
    }
}

/// A slow call, for as long as someone waits for it. If they stop before it's
/// answered, the game gets to stop as well.
struct SlowCall<'a> {
    game: &'a Game,
    id: u64,
}

impl<'a> SlowCall<'a> {
    fn new(game: &'a Game, id: u64) -> Self {
        Self { game, id }
    }
}

impl Drop for SlowCall<'_> {
    fn drop(&mut self) {
        let mut state = self.game.lock();
        if let Status::Connected(connection) = &mut state.status
            && connection.pending.remove(&self.id).is_some()
        {
            let _ = connection.to_game.send(ToGame::Cancel { id: self.id });
        }
    }
}

enum Status {
    Disconnected,
    Connected(Connection),
}

struct Updating {
    id: u64,
    to_game: mpsc::UnboundedSender<ToGame>,
    /// Why it hasn't worked so far.
    problem: Option<String>,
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
    NotConnected {
        /// Ours, for the player to connect to.
        port: u16,
    },
    Updating,
    CannotUpdate(String),
    Dropped {
        tool: String,
    },
    TimedOut {
        tool: String,
        after: Duration,
    },
    Failed(String),
    /// Only the bridge is left on the game's page (`ingame/src/bridge.ts`), and
    /// it can't do this. The text says what helps.
    NoSuchTool(String),
    Cancelled,
}

impl fmt::Display for CallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotConnected { port } => write!(
                f,
                "Bitburner isn't connected. Only the player can change that, so don't troubleshoot \
                 or retry: tell them what to do, and wait until they say it's done.\n\nIf they're \
                 new to the game, the tutorial it starts with comes first. They should follow it \
                 to the end and not leave it, because it can't be connected until then. Offer to \
                 help if they get stuck: `about/tutorial` in `read_guide` says how.\n\nAfter that, or \
                 if they've played before, they type these two commands in the game's terminal, \
                 the second one once the first has finished:\n\n```\n{}\n```\n\nIf they've done this \
                 before, the second is enough. If a browser asks whether the page may access their \
                 device or local network, they have to allow it.",
                install::commands(*port)
            ),
            Self::Updating => f.write_str(
                "The `mcp/mcp.js` in the game is still replacing itself with a new version. Tell \
                 the player, and don't retry until they ask.",
            ),
            Self::CannotUpdate(problem) => write!(
                f,
                "The `mcp/mcp.js` in the game is an old version, and it couldn't replace itself \
                 with the new one. {problem} Only the player can fix this, so don't troubleshoot \
                 or retry: tell them, and wait until they say it's done."
            ),
            Self::Dropped { tool } => write!(
                f,
                "The game disconnected while running `{tool}`, which may or may not have finished. \
                 If it only reads or watches, run it again once the game is back. If it can change \
                 something, tell the player, and don't run it again unless they ask."
            ),
            Self::TimedOut { tool, after } => write!(
                f,
                "The game is still busy after {} seconds, and `{tool}` hasn't answered. It may \
                 still finish. Tell the player, and don't run it again unless they ask. If the \
                 game stays stuck, they can kill `mcp/mcp.js` and run it again.",
                after.as_secs()
            ),
            Self::Failed(message) | Self::NoSuchTool(message) => f.write_str(message),
            Self::Cancelled => f.write_str("The call was cancelled."),
        }
    }
}

/// Set it, and only tell anyone if that changes something.
fn set(flag: &watch::Sender<bool>, value: bool) {
    flag.send_if_modified(|flag| std::mem::replace(flag, value) != value);
}

impl Game {
    /// `call_timeout` is how long a call may take before we stop waiting, and
    /// `grace` how long from now calls wait for a game to connect.
    pub(crate) fn new(call_timeout: Duration, grace: Duration, port: u16) -> Self {
        Self {
            call_timeout,
            grace_ends: Instant::now() + grace,
            arrival: Arc::new(Notify::new()),
            late_game: Arc::new(watch::Sender::new(false)),
            state: Arc::new(Mutex::new(State {
                status: Status::Disconnected,
                updating: None,
                next_id: 1,
                waits: 0,
                changes: 0,
                port,
            })),
        }
    }

    /// How long an ordinary call may take.
    pub(crate) fn call_timeout(&self) -> Duration {
        self.call_timeout
    }

    /// Count as something that can change the game, for as long as this is kept.
    pub(crate) fn changing(&self) -> Running<'_> {
        Running::new(self, false, Duration::ZERO)
    }

    /// Run a tool in the game. Never retried, because a call that failed may
    /// still have happened.
    pub(crate) async fn call(&self, tool: &str, args: Value) -> Result<Value, CallError> {
        self.call_as(tool, args, Kind::default()).await
    }

    /// Whether a call is running that stopping now would cut off, and mustn't.
    pub(crate) fn is_busy(&self, cut: Cut) -> bool {
        let state = self.lock();
        match cut {
            Cut::Nothing => state.waits + state.changes > 0,
            Cut::Waits => state.changes > 0,
            Cut::Everything => false,
        }
    }

    /// The same for a tool that's slow on purpose, or that only reads. Drop it to
    /// cancel a slow call.
    pub(crate) async fn call_as(
        &self,
        tool: &str,
        args: Value,
        Kind { extra, only_reads }: Kind,
    ) -> Result<Value, CallError> {
        let limit = self.call_timeout + extra;
        let (id, answer) = self
            .when_ready(|| self.start_call(tool, args.clone()))
            .await?;
        let _running = Running::new(self, only_reads, extra);
        let _slow = (extra > Duration::ZERO).then(|| SlowCall::new(self, id));
        match timeout(limit, answer).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err(CallError::Dropped {
                tool: tool.to_owned(),
            }),
            Err(_) => {
                if let Status::Connected(connection) = &mut self.lock().status {
                    connection.pending.remove(&id);
                }
                Err(CallError::TimedOut {
                    tool: tool.to_owned(),
                    after: limit,
                })
            }
        }
    }

    /// The current game's connection id, which changes when it reconnects.
    pub(crate) async fn connected(&self) -> Result<u64, CallError> {
        self.when_ready(|| {
            let state = self.lock();
            match &state.status {
                Status::Connected(connection) => Ok(connection.id),
                Status::Disconnected => Err(state.why_not()),
            }
        })
        .await
    }

    /// Try something that needs a game, waiting for one first if there's likely
    /// to be one soon: we've only just started, or one is updating itself.
    async fn when_ready<T>(
        &self,
        attempt: impl Fn() -> Result<T, CallError>,
    ) -> Result<T, CallError> {
        let update_ends = Instant::now() + UPDATE_WAIT;
        loop {
            // Listen before looking, or a game could arrive in between.
            let mut arrival = std::pin::pin!(self.arrival.notified());
            arrival.as_mut().enable();
            match attempt() {
                Err(CallError::NotConnected { .. }) if Instant::now() < self.grace_ends => {
                    let _ = timeout_at(self.grace_ends, arrival).await;
                }
                Err(CallError::Updating) if Instant::now() < update_ends => {
                    let _ = timeout_at(update_ends, arrival).await;
                }
                done => return done,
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
            Status::Disconnected => return Err(state.why_not()),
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
        // It could be another save. If it isn't, it says so right away.
        set(&self.late_game, false);
        if let Status::Connected(old) =
            std::mem::replace(&mut state.status, Status::Connected(connection))
        {
            let _ = old.to_game.send(ToGame::Replaced);
        }
        // This is how a game that's updating finds out that it worked.
        if let Some(old) = state.updating.take() {
            let _ = old.to_game.send(ToGame::Replaced);
        }
        self.arrival.notify_waiters();
        (id, frames)
    }

    /// Whether the player has finished a BitNode, as far as we know.
    pub(crate) fn late_game(&self) -> watch::Receiver<bool> {
        self.late_game.subscribe()
    }

    /// The connected game says that its player has finished a BitNode.
    pub(crate) fn reached_late_game(&self, connection_id: u64) {
        let state = self.lock();
        if matches!(&state.status, Status::Connected(c) if c.id == connection_id) {
            set(&self.late_game, true);
        }
    }

    /// Forget a connection, unless a newer game already took its place.
    pub(crate) fn disconnect(&self, connection_id: u64) {
        let mut state = self.lock();
        if matches!(&state.status, Status::Connected(c) if c.id == connection_id) {
            state.status = Status::Disconnected;
        }
        if matches!(&state.updating, Some(u) if u.id == connection_id) {
            state.updating = None;
        }
        self.arrival.notify_waiters();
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

    /// Have a game of another version replace itself with `script`. Returns its
    /// connection id and the frames to send it, starting with `outdated`. A
    /// working game stays connected until the new script takes over.
    pub(crate) fn update(&self, script: &GameScript) -> (u64, mpsc::UnboundedReceiver<ToGame>) {
        let (to_game, frames) = mpsc::unbounded_channel();
        let _ = to_game.send(ToGame::Outdated {
            version: script.version().to_owned(),
            script: script.source().to_owned(),
        });
        let mut state = self.lock();
        let id = state.take_id();
        let updating = Updating {
            id,
            to_game,
            problem: None,
        };
        if let Some(old) = state.updating.replace(updating) {
            let _ = old.to_game.send(ToGame::Replaced);
        }
        self.arrival.notify_waiters();
        (id, frames)
    }

    pub(crate) fn update_failed(&self, connection_id: u64, problem: String) {
        if let Some(updating) = &mut self.lock().updating
            && updating.id == connection_id
        {
            updating.problem = Some(problem);
        }
        self.arrival.notify_waiters();
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl State {
    /// Why there's no game to call.
    fn why_not(&self) -> CallError {
        match &self.updating {
            None => CallError::NotConnected { port: self.port },
            Some(Updating { problem: None, .. }) => CallError::Updating,
            Some(Updating {
                problem: Some(problem),
                ..
            }) => CallError::CannotUpdate(problem.clone()),
        }
    }

    fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }
}
