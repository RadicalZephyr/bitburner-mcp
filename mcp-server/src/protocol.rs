//! The frames the MCP server and the game exchange, one JSON object per
//! websocket text frame.
//!
//! The game opens with `hello`. The versions have to be equal, because the
//! two halves ship together. If they aren't, the game gets the right script in
//! `outdated` and replaces itself. So `hello`, `outdated`, `update_failed` and
//! `replaced` can never change: any version has to understand them from any
//! other.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum FromGame {
    Hello {
        version: String,
    },
    Result {
        id: u64,
        #[serde(default)]
        value: Value,
    },
    Error {
        id: u64,
        code: String,
        message: String,
    },
    /// The game couldn't switch to the script in `outdated`. It may say this
    /// more than once, because it can keep trying.
    UpdateFailed {
        message: String,
    },
    /// The version of the game itself. It's sent after `welcome`.
    Game {
        version: String,
    },
    /// Whoever plays this save has finished a BitNode. It's sent after `welcome`,
    /// as soon as the game knows, and never for anyone else.
    LateGame,
    /// The answer to `ping`.
    Pong,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ToGame {
    Welcome,
    /// The game script should be this one instead.
    Outdated {
        version: String,
        script: String,
    },
    /// Another game script took over, maybe the one from `outdated`. Stop.
    Replaced,
    Call {
        id: u64,
        tool: String,
        args: Value,
    },
    /// Are you there? The websocket has a ping of its own, but a browser answers
    /// that even while the page is frozen.
    Ping,
    /// Nobody wants the answer to a slow call any more.
    Cancel {
        id: u64,
    },
}
