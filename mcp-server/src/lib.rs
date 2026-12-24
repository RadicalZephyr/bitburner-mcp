//! Host-side MCP server for Bitburner.
//!
//! An MCP client (Claude Desktop, Claude Code, ...) starts the `shim`, which
//! passes messages to a `daemon` that every session shares and starts it if
//! need be. The daemon owns MCP: it answers clients by itself, whether or not
//! a game is running, and the game only executes tools.
//!
//! The game page can't listen for connections, so the in-game script dials out
//! to the daemon over a websocket. `protocol` has the frames.

mod api;
mod augment;
mod catalog;
mod daemon;
mod frozen;
mod game;
mod game_link;
mod guide;
mod install;
mod loops;
mod mcp;
mod permission;
mod play_style;
mod protocol;
mod script;
mod scripts_folder;
mod shim;
mod sync;

pub use crate::catalog::{Session, Tier};
pub use crate::daemon::{Cut, DaemonOptions, daemon};
pub use crate::install::DEFAULT_PORT;

/// The release, and which build it is if it isn't one. `build.rs` makes it.
pub const VERSION: &str = env!("BUILD_VERSION");

pub use crate::play_style::default_folder;
pub use crate::script::GameScript;
pub use crate::shim::{shim, stop, stop_between_changes};
