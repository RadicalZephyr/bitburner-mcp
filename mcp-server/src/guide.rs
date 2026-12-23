//! The guide to the game, which works without one.
//!
//! New players must not find out from us what comes later, not even that there
//! is something to find out. Anything we send a model can end up on their
//! screen, in its answer or its visible thinking. So nothing here says what not
//! to reveal: the late pages just don't exist for them.

include!(concat!(env!("OUT_DIR"), "/pages.rs"));

/// How to help, for everyone but experienced players who start over.
const HOW_TO_HELP: &str = "\
This is a guide for someone playing Bitburner. Start with `play_style`, which says how this \
person wants to play and how to help them. Give one step at a time: say what to click or type and \
what they should see, then wait until they tell you how it went. When they say something is done, \
check it in the game before you go on.";

/// What new players may hear. In headless trials with Claude, leaving this out
/// had the model give the ending away in most answers about how to win. Try the
/// risky questions again after changing it.
const NEW_PLAYER: &str = "\
When they ask about the game, answer from \
`read_guide` and their current state, and only from those: what you know about the game from \
elsewhere may not match the version they're playing. Look in the guide before you answer. Help \
with where they are now and with their next step. If the guide doesn't answer something, say that \
it's something to find out by playing, leave it there, and suggest what to do next. When they want \
help with a script, use what you know about JavaScript and the `ns` functions as usual.";

/// The same once they've finished a BitNode.
const LATE_GAME: &str = "\
They've finished a BitNode, so you may talk about everything in the game. When they ask about it, \
look in `read_guide` before you answer, because what you know from elsewhere may not match the \
version they're playing. When they want help with a script, use what you know about JavaScript and \
the `ns` functions as usual.";

/// Goes with one answer when that's found out, because the instructions a
/// session started with can't change any more.
pub(crate) const REACHED_LATE_GAME: &str = "\
Note: this player has finished a BitNode, so you may talk about everything in the game now. \
`read_guide` and `read_api` have more pages than before, and there's a tool called `factions`. Go \
on helping them the way they want to be helped.";

/// How to help the person playing.
pub(crate) fn instructions(late_game: bool) -> String {
    let about = if late_game { LATE_GAME } else { NEW_PLAYER };
    format!("{HOW_TO_HELP}\n\n{about}")
}

/// The page, or the list of pages if there's no name. The error is for a model.
pub(crate) fn read(page: Option<&str>, late_game: bool) -> Result<String, String> {
    let late = if late_game { LATE } else { &[] };
    let mut pages = EARLY.iter().chain(late);
    let Some(asked) = page else {
        let list: Vec<_> = pages
            .map(|(name, text)| format!("{name}: {}", title(text)))
            .collect();
        return Ok(list.join("\n"));
    };
    let name = asked.trim_matches('/').trim_end_matches(".md");
    pages
        .find(|(page, _)| *page == name)
        .map(|(_, text)| (*text).to_owned())
        .ok_or_else(|| {
            format!("There is no page called {asked}. Leave out `page` to get the list.")
        })
}

fn title(text: &str) -> &str {
    let first = text.lines().next().unwrap_or_default();
    first.trim_start_matches('#').trim()
}
