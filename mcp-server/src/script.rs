//! The script the game should be running.

use std::sync::Arc;

use anyhow::{Context, Result};

const BUILT_IN: &str = include_str!("../../ingame/dist/mcp/mcp.js");

/// What the first line starts with, before the version. `ingame/build/stamp.ts`
/// writes it.
const MARK: &str = "// bitburner-mcp ";

/// A copy of `mcp.js` and its version. A game that runs any other version gets
/// this one. Cheap to clone.
#[derive(Clone, Debug)]
pub struct GameScript {
    version: Arc<str>,
    source: Arc<str>,
}

impl GameScript {
    /// The one we were built with.
    pub fn built_in() -> Result<Self> {
        Self::new(BUILT_IN)
    }

    /// `source` has to say its version on the first line.
    pub fn new(source: &str) -> Result<Self> {
        let first = source.lines().next().unwrap_or_default();
        let version = first
            .strip_prefix(MARK)
            .with_context(|| format!("the game script starts with {first:?}, not its version"))?;
        Ok(Self {
            version: version.into(),
            source: source.into(),
        })
    }

    pub fn version(&self) -> &str {
        &self.version
    }

    pub(crate) fn source(&self) -> &str {
        &self.source
    }
}
