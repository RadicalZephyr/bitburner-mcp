//! Copies what changed in the scripts folder into the game before each call.
//!
//! It happens then and not when a file changes, because by the time a model
//! calls the game it's done writing, and the call's result can say what
//! happened. The folder always wins, and nothing is ever deleted.

use std::collections::HashMap;
use std::path::PathBuf;

use serde_json::json;
use tokio::sync::Mutex;

use crate::game::{CallError, Game};
use crate::{
    loops,
    scripts_folder::{self, Stamp},
};

/// Tells a model about it, because no tool does.
pub(crate) const INSTRUCTIONS: &str = "\
Scripts and text files in the scripts folder on this computer are copied to the same path on the \
player's home server in Bitburner before each call to the game, if they changed. So edit them \
there, and don't use `write_file` for them: the folder's version replaces the one in the game. \
Deleting a file from the folder leaves it in the game. A script that's already running keeps its \
old code until it's started again.";

/// The most names to list in a result.
const NAMES: usize = 10;

pub(crate) struct Sync {
    folder: PathBuf,
    /// Held while syncing, so that calls at the same time don't get ahead of it.
    done: Mutex<Done>,
}

/// What the game has from us.
#[derive(Default)]
struct Done {
    /// Another connection can be another save, so it has nothing yet.
    connection: Option<u64>,
    files: HashMap<String, Stamp>,
}

impl Sync {
    pub(crate) fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            done: Mutex::default(),
        }
    }

    /// Bring the game up to date. Returns what there is to say about it, for
    /// the result of the call that comes next. If the game can't be reached,
    /// that's nothing, because the call will say so itself.
    pub(crate) async fn run(&self, game: &Game) -> Option<String> {
        let mut done = self.done.lock().await;
        let connection = game.connected().await.ok()?;
        if done.connection != Some(connection) {
            *done = Done {
                connection: Some(connection),
                ..Done::default()
            };
        }
        let files = match scripts_folder::list(&self.folder).await {
            Ok(files) => files,
            Err(err) => return Some(format!("Nothing was synced. {err}")),
        };

        let mut synced = Vec::new();
        let mut problems = Vec::new();
        for (path, stamp) in files {
            if done.files.get(&path) == Some(&stamp) {
                continue;
            }
            match self.copy(game, &path).await {
                Ok(note) => {
                    synced.push(path.clone());
                    problems.extend(note);
                }
                Err(Some(problem)) => problems.push(format!("{path} wasn't synced: {problem}")),
                Err(None) => break,
            }
            // A file with a problem isn't tried again until it changes.
            done.files.insert(path, stamp);
        }
        describe(&synced, &problems)
    }

    /// Returns what we have to say about the file, if anything. The error is
    /// what's wrong with it, or nothing if it's the game
    /// that's gone, or that can't write files right now.
    async fn copy(&self, game: &Game, path: &str) -> Result<Option<String>, Option<String>> {
        let content = scripts_folder::read(&self.folder, path)
            .await
            .map_err(|err| Some(err.to_string()))?;
        let args = json!({"path": path, "content": content, "replace": true});
        match game.call("write_file", args).await {
            Ok(_) => Ok(loops::note(path, &content)),
            Err(CallError::Failed(problem)) => Err(Some(problem)),
            Err(_) => Err(None),
        }
    }
}

fn describe(synced: &[String], problems: &[String]) -> Option<String> {
    let mut lines = Vec::new();
    if !synced.is_empty() {
        let mut names = synced[..synced.len().min(NAMES)].join(", ");
        if synced.len() > NAMES {
            names += &format!(" and {} more", synced.len() - NAMES);
        }
        lines.push(format!("Synced to the game before this call: {names}."));
    }
    lines.extend_from_slice(problems);
    (!lines.is_empty()).then(|| lines.join("\n"))
}
