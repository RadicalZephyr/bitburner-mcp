//! The reference for the game's `ns` functions, which works without a game.
//!
//! `ingame/build/api.ts` makes the pages from the game's type definitions, for
//! each version that people have. New players have a set of their own, without
//! what comes later in the game, so here those pages just don't exist. See
//! `guide.rs` for why.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use semver::Version;
use serde::Deserialize;

const API_JSON: &str = include_str!("../../ingame/generated/api.json");

/// Oldest first.
static API: LazyLock<BTreeMap<Version, Api>> =
    LazyLock::new(|| serde_json::from_str(API_JSON).expect("our own build wrote this"));

#[derive(Deserialize)]
struct Api {
    early: Pages,
    late: Pages,
}

impl Api {
    fn pages(&self, late_game: bool) -> &Pages {
        if late_game { &self.late } else { &self.early }
    }
}

#[derive(Deserialize)]
struct Pages {
    index: String,
    pages: BTreeMap<String, String>,
}

/// The most suggestions to make for a name that isn't there.
const SUGGESTIONS: usize = 5;

/// A function, group or type, or the list of them if there's no name, for the
/// version that the player's game is, if we know. The error is for a model.
pub(crate) fn read(
    name: Option<&str>,
    late_game: bool,
    game: Option<&Version>,
) -> Result<String, String> {
    let (version, api) = closest(game);
    let Pages { index, pages } = api.pages(late_game);
    let Some(asked) = name else {
        return Ok(format!("{}\n\n{index}", about(version, game)));
    };
    let name = asked.trim().trim_end_matches("()");
    let name = name.strip_prefix("ns.").unwrap_or(name);
    if let Some(page) = pages.get(name) {
        return Ok(page.clone());
    }

    // This says nothing about pages that this session couldn't read there either.
    let other = |(_, api): &(&Version, &Api)| api.pages(late_game).pages.contains_key(name);
    if let Some((other, _)) = API.iter().find(other) {
        let change = if other > version {
            format!("is new in Bitburner {other}")
        } else {
            format!("was only there up to Bitburner {other}")
        };
        return Err(match game {
            Some(game) => format!("`{name}` {change}, and this game is version {game}."),
            None => format!(
                "`{name}` {change}, and this is for {version}, because no game has been connected \
                 yet."
            ),
        });
    }

    // Often it's the group that's missing, as in `buyStock`.
    let suffix = format!(".{}", name.to_lowercase());
    let similar: Vec<_> = pages
        .keys()
        .filter(|page| format!(".{}", page.to_lowercase()).ends_with(&suffix))
        .take(SUGGESTIONS)
        .map(String::as_str)
        .collect();
    let hint = if similar.is_empty() {
        "Leave out `name` to get the list.".to_owned()
    } else {
        format!("Did you mean {}?", similar.join(" or "))
    };
    Err(format!(
        "There is nothing called {asked} in the API. {hint}"
    ))
}

/// The reference to use for a game: its own, or else the last one before it.
/// Without a game it's the oldest, because later ones mostly add things.
fn closest(game: Option<&Version>) -> (&'static Version, &'static Api) {
    game.and_then(|game| API.iter().rfind(|(version, _)| *version <= game))
        .or_else(|| API.first_key_value())
        .expect("a version")
}

fn about(version: &Version, game: Option<&Version>) -> String {
    match game {
        None => format!(
            "For Bitburner {version}. No game has been connected yet, so it may be another version."
        ),
        Some(game) if game == version => format!("For Bitburner {version}, like this game."),
        Some(game) if game > version => {
            format!("For Bitburner {version}. This game is {game}, so it can have more than this.")
        }
        Some(game) => format!(
            "For Bitburner {version}. This game is {game}, so some of this may not exist there."
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_the_closest_version() {
        let version = |text: &str| Version::parse(text).unwrap();
        for (game, expected) in [
            (None, "3.0.1"),
            (Some("3.0.1"), "3.0.1"),
            (Some("3.0.2"), "3.0.2"),
            (Some("3.1.0"), "3.0.2"),
            (Some("2.8.1"), "3.0.1"),
        ] {
            let game = game.map(version);
            let (used, _) = closest(game.as_ref());
            assert_eq!(*used, version(expected), "{game:?}");
            let about = about(used, game.as_ref());
            assert!(about.contains(expected), "{about}");
            let same = game.as_ref() == Some(used);
            assert_eq!(about.contains("like this game"), same, "{about}");
        }
    }
}
