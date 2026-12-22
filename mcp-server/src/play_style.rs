//! What the person playing is like, and what that means for helping them.
//!
//! The model asks and saves the answers with a tool, because that works in
//! every client. They're about the person, so they're kept on the computer and
//! not in the game.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::fs;

const FILE: &str = "play_style.json";

/// What's saved. Either can be missing, if they only answered one.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
struct PlayStyle {
    programming: Option<Programming>,
    scripts: Option<Scripts>,
}

/// How much they've programmed. The names are the ones in `tools.json`.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
enum Programming {
    #[serde(rename = "never")]
    Never,
    #[serde(rename = "a little")]
    ALittle,
    #[serde(rename = "comfortable")]
    Comfortable,
}

/// Who should write the scripts.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
enum Scripts {
    #[serde(rename = "teach me")]
    TeachMe,
    #[serde(rename = "write them with me")]
    Together,
    #[serde(rename = "write them for me")]
    WriteThem,
}

/// Save whatever answers are in `args`, and say how to help this person.
/// Answers from before stay when there's no new one.
pub(crate) async fn play_style(folder: &Path, args: &Value) -> Result<String> {
    let mut style = load(folder).await;
    let new: PlayStyle = serde_json::from_value(args.clone())?;
    if new.programming.is_some() || new.scripts.is_some() {
        style.programming = new.programming.or(style.programming);
        style.scripts = new.scripts.or(style.scripts);
        save(folder, style)
            .await
            .context("The answers couldn't be saved.")?;
        return Ok(advice(style));
    }
    Ok(match remembered(style) {
        Some(before) => format!("{before}\n\n{}", advice(style)),
        None => advice(style),
    })
}

/// What they said another time. People say things like this before a model looks
/// here, and it has to notice when that's different.
fn remembered(style: PlayStyle) -> Option<String> {
    let programming = match style.programming? {
        Programming::Never => "they've never programmed",
        Programming::ALittle => "they've programmed a little",
        Programming::Comfortable => "they're comfortable with programming",
    };
    let scripts = match style.scripts? {
        Scripts::TeachMe => "want to learn to write scripts themselves",
        Scripts::Together => "want to write scripts together with you",
        Scripts::WriteThem => "want scripts written for them",
    };
    Some(format!(
        "Saved from an earlier conversation: {programming}, and {scripts}. If they've said \
         anything different in this one, call `play_style` again with that before you go on."
    ))
}

/// Without a file that makes sense, we just ask again.
async fn load(folder: &Path) -> PlayStyle {
    match fs::read(folder.join(FILE)).await {
        Ok(json) => serde_json::from_slice(&json).unwrap_or_else(|err| {
            tracing::warn!(%err, "ignoring a damaged play style");
            PlayStyle::default()
        }),
        Err(err) => {
            if err.kind() != ErrorKind::NotFound {
                tracing::warn!(%err, "reading the play style");
            }
            PlayStyle::default()
        }
    }
}

async fn save(folder: &Path, style: PlayStyle) -> Result<()> {
    fs::create_dir_all(folder).await?;
    // Replaced in one go, so that nobody reads half a file.
    let new = folder.join(format!("{FILE}.new"));
    fs::write(&new, serde_json::to_vec_pretty(&style)?).await?;
    fs::rename(new, folder.join(FILE)).await?;
    Ok(())
}

fn advice(style: PlayStyle) -> String {
    let (Some(programming), Some(scripts)) = (style.programming, style.scripts) else {
        return questions(style);
    };
    let how = match (programming, scripts) {
        (Programming::Never, Scripts::WriteThem) => {
            "They've never programmed, and want scripts written for them so they can play. Keep \
             code out of the conversation, except what they have to paste, unless they ask about \
             it. Say in a sentence what each script does for them. Use everyday words, and explain \
             any word from the game the first time it comes up."
        }
        (Programming::Never, Scripts::TeachMe) => {
            "They've never programmed, and want to learn. Start with a script of a few lines, and \
             explain each line in plain words. Let them change something small and see what \
             happens before you add more. Introduce one new idea at a time."
        }
        (Programming::Never, Scripts::Together) => {
            "They've never programmed, and want to learn while you write the scripts. Write each \
             script yourself, a few lines at first, and explain the idea behind it in plain words, \
             not every line. Then suggest one small change they can make themselves, and what they \
             should see when it works."
        }
        (Programming::ALittle, Scripts::Together) => {
            "They've programmed a little, and want to write scripts together with you. Write the \
             parts that are new to them and explain those, and leave a part they can manage for \
             them to fill in."
        }
        (Programming::Comfortable, Scripts::Together) => {
            "They're comfortable with programming, and want to write scripts together with you. Agree \
             on the approach first, then draft the script and go over it with them."
        }
        (Programming::ALittle, Scripts::WriteThem) => {
            "They've programmed a little, and want scripts written for them so they can play. Keep \
             scripts short and readable, and say in a few sentences how each one works."
        }
        (Programming::ALittle, Scripts::TeachMe) => {
            "They've programmed a little, and want to learn. Describe what the next script has to \
             do and which `ns` functions it needs, and let them try it before you show yours. \
             Explain what's particular to the game, like RAM, threads and `await`."
        }
        (Programming::Comfortable, Scripts::WriteThem) => {
            "They're comfortable with programming, and want scripts written for them. Give them \
             complete scripts, with the design in a few sentences and the trade-offs you made."
        }
        (Programming::Comfortable, Scripts::TeachMe) => {
            "They're comfortable with programming, and want to work scripts out themselves. Explain \
             how the game works and what limits a script, and leave the code to them unless they \
             ask for it."
        }
    };
    let mut text = how.to_owned();
    if matches!(programming, Programming::Never) {
        text += "\n\nIf they've just started, they learn the basics from the game's own tutorial, \
                 so send them there instead of teaching those yourself. `about/tutorial` in \
                 `read_guide` says how to help with it, and `about/after_tutorial` what to do next. \
                 Someone who finished it has `n00dles.js`.\n\nWhen they change a script themselves, show the \
                 whole script as it should look afterwards, and say which lines are new. Given \
                 only a few lines, they can't tell which of those they already have.";
    }
    text += "\n\nCheck that a script fits in the free RAM before you give it to them. If you have \
             `write_file`, offer to save scripts in the game for them, so they don't have to paste. \
             They start scripts themselves, by typing `run` in the game's terminal, unless they ask you to.\
             \n\nIf this stops fitting them, or they want something else, call `play_style` with \
             the new answer.";
    text
}

/// What to ask, for the answers we don't have.
fn questions(style: PlayStyle) -> String {
    let mut text = "Before anything else, find out how they want to play. Ask this in your own \
                    words, and don't guess:\n"
        .to_owned();
    if style.programming.is_none() {
        text += "\n- Have they programmed before: never, a little, or are they comfortable with \
                 it?";
    }
    if style.scripts.is_none() {
        text += "\n- Do they want to learn to write the scripts, write them together with you, or \
                 have you write them so they can play?";
    }
    text += "\n\nIf they asked something, answer it briefly first. Then call `play_style` with what \
         they said, and it tells you how to help them.";
    text
}

/// Where to keep things on this computer, or nothing if we can't tell.
pub fn default_folder() -> Option<PathBuf> {
    let from = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let base = if cfg!(windows) {
        from("APPDATA")
    } else if cfg!(target_os = "macos") {
        from("HOME").map(|home| home.join("Library/Application Support"))
    } else {
        from("XDG_DATA_HOME").or_else(|| from("HOME").map(|home| home.join(".local/share")))
    };
    base.map(|base| base.join("bitburner-mcp"))
}
