//! Installing augmentations. The game stops `mcp.js` halfway, so one call from a
//! client takes several to the game: this one keeps it all together.

use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::{Instant, sleep};

use crate::game::{CallError, Game, Kind};

/// Pause before looking again whether the game is back. It usually takes a few
/// seconds.
const RETRY: Duration = Duration::from_millis(500);

/// What the client asked for, and what we know about it.
pub(crate) struct Install<'a> {
    /// `then`, `args` and `wait_seconds`, checked already.
    pub(crate) args: &'a Value,
    /// Whether to ask the player first.
    pub(crate) ask: bool,
    /// What to call the client in the question.
    pub(crate) app: String,
    /// Time for the answer, on top of the usual.
    pub(crate) extra: Duration,
}

/// Install what's bought, wait for the game to come back, and start a script.
/// The error is for the model.
pub(crate) async fn install(game: &Game, install: Install<'_>) -> Result<Value, String> {
    // A restart in between would leave nobody to say how it went.
    let _busy = game.changing();
    let id = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |now| now.as_nanos())
        .to_string();
    let then = &install.args["then"];
    let mut args = json!({"id": id, "ask": install.ask, "app": install.app});
    if !then.is_null() {
        args["then"] = then.clone();
    }
    let kind = Kind {
        extra: install.extra,
        only_reads: false,
        can_wait: false,
    };
    match game.call_as("install_augmentations", args, kind).await {
        Ok(outcome) => return Err(not_installed(&outcome)),
        // That's what an install looks like from here.
        Err(CallError::Dropped { .. }) => {}
        Err(err) => return Err(err.to_string()),
    }

    let mut report = come_back(game, &id).await?;
    if !then.is_null() {
        let mut args = json!({"path": then});
        for name in ["args", "wait_seconds"] {
            if let Some(value) = install.args.get(name) {
                args[name] = value.clone();
            }
        }
        report["then"] = match game.call("run_script", args).await {
            Ok(started) => started,
            Err(err) => json!({"error": err.to_string()}),
        };
    }
    Ok(report)
}

/// Ask how it went until someone can say so. Until `mcp.js` is there again, it's
/// nobody or the bridge.
async fn come_back(game: &Game, id: &str) -> Result<Value, String> {
    let deadline = Instant::now() + game.call_timeout();
    loop {
        match game.call("installed", json!({"id": id})).await {
            Ok(report) => return Ok(report),
            Err(CallError::Failed(message)) => return Err(message),
            Err(err) if Instant::now() > deadline => {
                return Err(format!(
                    "The game disconnected, which it does when it installs augmentations, but it \
                     hasn't come back. So they're probably installed, and nothing was started \
                     afterwards. Don't install again. {err}"
                ));
            }
            Err(_) => sleep(RETRY).await,
        }
    }
}

fn not_installed(outcome: &Value) -> String {
    match outcome.as_str() {
        Some("refused") => {
            "The game asked the player whether to install, and they said no. Nothing happened. \
             Don't try again unless they bring it up."
        }
        _ => {
            "The game asked the player whether to install, and they didn't answer in time. Nothing \
             was installed, and that question doesn't count any more. Call this again once they \
             say they're ready."
        }
    }
    .to_owned()
}
