//! What to say about a game that doesn't respond.
//!
//! A script that never pauses stops the whole page, `mcp.js` included, and
//! nothing in the page can end it. Reloading isn't enough: the game starts the
//! same scripts again. From here, a frozen game looks like one that's only
//! busy, except that it takes longer.

use std::fmt;
use std::time::Duration;

use tokio::time::Instant;

/// After this, it's more likely an endless loop than a lot of work.
const PROBABLY_STUCK: Duration = Duration::from_secs(60);

/// How long the news that the game was frozen is worth telling.
const OLD_NEWS: Duration = Duration::from_secs(30 * 60);

/// What the game runs in, which decides how to restart it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Platform {
    Steam,
    Browser,
    /// It didn't say.
    Unknown,
}

const STEAM: &str = "They play on Steam. If the game shows a window that says it's unresponsive, they leave \
                     \"Kill all running scripts\" ticked there and click Restart. If there's no such \
                     window, they choose Reloads > Reload & Kill All Scripts in the menu at the top \
                     of the game's window.";
const BROWSER: &str = "They play in a browser. They close the game's tab, and confirm that if the browser \
                       says that the page isn't responding. Then they open \
                       https://bitburner-official.github.io/?noScripts in a new tab.";

impl Platform {
    /// How to start the game without its scripts.
    fn restart(self) -> String {
        match self {
            Self::Steam => STEAM.to_owned(),
            Self::Browser => BROWSER.to_owned(),
            Self::Unknown => format!("One of these is right:\n\n{STEAM}\n\n{BROWSER}"),
        }
    }
}

/// The last thing a model started, which is the first to suspect.
#[derive(Clone, Debug)]
pub(crate) struct Started {
    pub(crate) what: String,
    pub(crate) at: Instant,
}

/// A time when the game didn't respond.
#[derive(Clone, Debug)]
pub(crate) struct Freeze {
    /// To tell a session about each one once.
    pub(crate) number: u64,
    pub(crate) platform: Platform,
    pub(crate) since: Instant,
    pub(crate) suspect: Option<Started>,
    pub(crate) end: Option<End>,
}

#[derive(Clone, Debug)]
pub(crate) struct End {
    pub(crate) at: Instant,
    /// Whether it's another start of the game, or it came round by itself.
    pub(crate) restarted: bool,
}

impl Freeze {
    fn suspect(&self) -> String {
        match &self.suspect {
            // Something from hours ago is no more likely than anything else.
            Some(Started { what, at }) if self.since.duration_since(*at) < OLD_NEWS => format!(
                " The last thing started from here was {what}, {} before that.",
                roughly(self.since.duration_since(*at))
            ),
            _ => String::new(),
        }
    }

    /// Goes with the first answer after the game is back, unless that was long
    /// ago.
    pub(crate) fn news(&self) -> Option<String> {
        let end = self
            .end
            .as_ref()
            .filter(|end| end.at.elapsed() < OLD_NEWS)?;
        let suspect = self.suspect();
        Some(if end.restarted {
            format!(
                "Note: the game froze, and has been started again since.{suspect} Before you or the \
                 player start any script again, find the one that froze it: read what was started \
                 or changed last, and ask the player if they changed or started one themselves. Look \
                 for a loop that can go round without getting to an `await`, also when an `if` skips \
                 it. Fix that first, for example with `await ns.sleep(1000)` in the loop, or the \
                 game freezes again. Then tell the player what it was."
            )
        } else {
            format!(
                "Note: the game didn't respond for about {}, and then came back by itself.\
                 {suspect} Some script probably works for a long time without an `await`, or a lot \
                 of scripts do at once. If it was one of yours, fix or stop it before it gets \
                 worse.",
                roughly(end.at.duration_since(self.since))
            )
        })
    }

    /// What to do once the game is gone, probably because the player followed
    /// our advice.
    pub(crate) fn restarting(&self) -> String {
        format!(
            "The game froze, and now it's gone, so the player is probably restarting it. That has \
             to be without its scripts, or it freezes again. {}",
            self.platform.restart()
        )
    }
}

/// A call that got no answer because the game doesn't respond.
#[derive(Debug)]
pub(crate) struct Unresponsive {
    pub(crate) tool: String,
    /// Whether the game got the call.
    pub(crate) sent: bool,
    pub(crate) only_reads: bool,
    pub(crate) silent: Duration,
    pub(crate) freeze: Freeze,
    /// What starts `mcp.js` again.
    pub(crate) command: String,
}

impl fmt::Display for Unresponsive {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self {
            tool,
            sent,
            only_reads,
            silent,
            freeze,
            command,
        } = self;
        write!(
            f,
            "Bitburner isn't responding. It's connected, but there's been no sign of life for {}.",
            roughly(*silent)
        )?;
        match (sent, only_reads) {
            (false, _) => write!(f, " So `{tool}` wasn't sent, and nothing happened.")?,
            (true, true) => write!(f, " `{tool}` only reads, so nothing is lost.")?,
            (true, false) => write!(
                f,
                " It got `{tool}` before that, so that may have happened, wholly or in part."
            )?,
        }
        f.write_str(&freeze.suspect())?;
        if *silent < PROBABLY_STUCK {
            write!(
                f,
                "\n\nIt may only be busy, and come back by itself. Ask the player whether the game \
                 reacts when they click something. If it does, try again. If it's slow because of a \
                 script, `stop_script` can still get through, because it waits up to two minutes for \
                 a gap. If the game stays frozen for a minute, it's stuck, and only the player can \
                 help it:"
            )?;
        } else {
            write!(
                f,
                "\n\nA script is probably stuck in a loop that never pauses. No tool can end that, so \
                 don't try others. Only the player can, so tell them how, and wait until they say \
                 it's done:"
            )?;
        }
        write!(
            f,
            "\n\n{}\n\nTell them not to just reload the game, because that starts the same scripts \
             again. This way every script is stopped, and what happened since the last automatic \
             save is lost, usually about a minute. Their files stay. When the game is back, they \
             type this in its terminal:\n\n```\n{command}\n```\n\nDon't start the script again \
             before its loop is fixed.",
            freeze.platform.restart()
        )
    }
}

fn roughly(time: Duration) -> String {
    match time.as_secs() {
        0 | 1 => "a second".to_owned(),
        seconds @ 2..120 => format!("{seconds} seconds"),
        seconds => format!("{} minutes", seconds / 60),
    }
}
