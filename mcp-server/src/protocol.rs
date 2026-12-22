//! The frames the MCP server and the game exchange, one JSON object per
//! websocket text frame.
//!
//! The game opens with `hello`. The versions have to be equal, because the
//! two halves ship together. `hello` and `outdated` can never change shape:
//! they're how two versions that disagree about everything else find out.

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
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ToGame {
    Welcome,
    /// The game script is a different version from ours, which is `version`.
    Outdated {
        version: &'static str,
    },
    /// A newer game took over. Don't reconnect.
    Replaced,
    Call {
        id: u64,
        tool: String,
        args: Value,
    },
}
