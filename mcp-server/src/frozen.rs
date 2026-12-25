//! What to say about a game that doesn't respond.
//!
//! A script that never pauses stops the whole page, `mcp.js` included, and
//! nothing in the page can end it. Reloading isn't enough: the game starts the
//! same scripts again. From here, a frozen game looks like one that's only
//! busy, except that it takes longer.
//!
//! It isn't always a script. The game has also been silent for up to six minutes
//! right after its window had been hidden for hours, and then went on as before.

use std::fmt;
use std::time::Duration;

use tokio::time::Instant;

/// After this, it's more likely an endless loop than a lot of work. A game that
/// was stopping thousands of scripts has taken minutes, though.
const PROBABLY_STUCK: Duration = Duration::from_secs(120);

/// How long we remember that a game was silent and came back.
const MEMORY: Duration = Duration::from_secs(10 * 60);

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

/// Restarting loses progress and waiting doesn't, so this comes first.
const HIDDEN: &str = "First ask the player whether they've just come back to the game after it was hidden for \
                      a long time, like behind another window or a locked screen. Then it's \
                      probably only catching up, which can take minutes and loses nothing: wait up to \
                      ten minutes before they restart it. If they don't answer, try again after that \
                      too.";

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

/// The times when this start of the game was silent for a while and came back,
/// each with how long that was. One that has done so is slow, and not stuck.
#[derive(Debug, Default)]
pub(crate) struct Gaps(Vec<(Instant, Duration)>);

impl Gaps {
    pub(crate) fn add(&mut self, now: Instant, silent: Duration) {
        self.0
            .retain(|(ended, _)| now.duration_since(*ended) < MEMORY);
        self.0.push((now, silent));
    }

    pub(crate) fn recent(&self, now: Instant) -> Option<Slow> {
        let recent = self
            .0
            .iter()
            .filter(|(ended, _)| now.duration_since(*ended) < MEMORY);
        let longest = recent.clone().map(|(_, silent)| *silent).max()?;
        Some(Slow {
            times: recent.count(),
            longest,
        })
    }
}

/// How a slow game has been lately.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Slow {
    times: usize,
    longest: Duration,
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
                 {suspect} That happens when the player comes back to the game after it was hidden \
                 for a long time, like behind another window or a locked screen. Ask them about that \
                 before you search any scripts. If that wasn't it, some script probably works for a \
                 long time without an `await`, or a lot of scripts do at once. If it was one of \
                 yours, fix or stop it before it gets worse.",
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
    /// If it has been silent before, and came back.
    pub(crate) slow: Option<Slow>,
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
            slow,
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
        write!(f, "\n\n{HIDDEN}")?;
        if *silent >= PROBABLY_STUCK {
            f.write_str(
                "\n\nIf it wasn't hidden, a script is probably stuck in a loop that never pauses. No tool can end that, so \
                 don't try others. It may only come back by itself if something big was going on, \
                 like stopping thousands of scripts. Otherwise only the player can help it, so tell \
                 them how, and wait until they say it's done:",
            )?;
        } else {
            if let Some(Slow { times, longest }) = slow {
                let longest = roughly(*longest);
                let before = match times {
                    1 => format!("silent for {longest} in the last ten minutes, and came back"),
                    times => format!(
                        "silent {times} times in the last ten minutes, for up to {longest}, and came \
                         back each time"
                    ),
                };
                write!(
                    f,
                    "\n\nIt's slow, and not stuck: it has been {before}. Wait a moment, and try again."
                )?;
            } else {
                f.write_str(
                    "\n\nIt may only be busy, and come back by itself. Ask the player whether the game \
                     reacts when they click something. If it does, try again.",
                )?;
            }
            f.write_str(
                " If a script makes it slow, `stop_script` can still get through, because it waits up \
                 to two minutes for a gap. Call it alone: anything else at the same time makes the \
                 game slower. If the game stays silent for two minutes, it's probably stuck, and only \
                 the player can help it:",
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

#[cfg(test)]
mod tests {
    use super::*;

    fn unresponsive(silent: u64, slow: Option<Slow>) -> String {
        Unresponsive {
            tool: "player".to_owned(),
            sent: false,
            only_reads: true,
            silent: Duration::from_secs(silent),
            freeze: Freeze {
                number: 1,
                platform: Platform::Steam,
                since: Instant::now(),
                suspect: None,
                end: None,
            },
            slow,
            command: "run mcp/mcp.js".to_owned(),
        }
        .to_string()
    }

    #[test]
    fn tells_slow_from_stuck() {
        let slow = Some(Slow {
            times: 3,
            longest: Duration::from_secs(40),
        });
        let [unknown, slow, stuck, stuck_after_all] = [
            unresponsive(15, None),
            unresponsive(15, slow),
            unresponsive(120, None),
            unresponsive(120, slow),
        ];

        assert!(unknown.contains("may only be busy"), "{unknown}");
        assert!(
            slow.contains("silent 3 times in the last ten minutes, for up to 40 seconds"),
            "{slow}"
        );
        for text in [&stuck, &stuck_after_all] {
            assert!(text.contains("loop that never pauses"), "{text}");
            assert!(!text.contains("not stuck"), "{text}");
        }
        for text in [&unknown, &slow, &stuck, &stuck_after_all] {
            let hidden = text.find("hidden for a long time").expect("a question");
            let restart = text.find("Reload & Kill All Scripts").expect("steps");
            assert!(hidden < restart, "{text}");
        }
        // They may see for themselves that it's stuck, so all of them say how to
        // get out.
        for text in [unknown, slow] {
            assert!(text.contains("Reload & Kill All Scripts"), "{text}");
        }
    }

    #[test]
    fn forgets_after_ten_minutes() {
        let mut gaps = Gaps::default();
        let now = Instant::now();
        assert_eq!(gaps.recent(now), None);
        gaps.add(now, Duration::from_secs(40));
        let later = now + MEMORY / 2;
        gaps.add(later, Duration::from_secs(5));

        let slow = |times, seconds| {
            let longest = Duration::from_secs(seconds);
            Some(Slow { times, longest })
        };
        assert_eq!(gaps.recent(later), slow(2, 40));
        assert_eq!(gaps.recent(now + MEMORY), slow(1, 5));
        assert_eq!(gaps.recent(later + MEMORY), None);
    }
}
