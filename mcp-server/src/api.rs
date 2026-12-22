//! The reference for the game's `ns` functions, which works without a game.
//!
//! `ingame/build/api.ts` makes the pages from the game's type definitions. New
//! players have a set of their own, without what comes later in the game, so
//! here those pages just don't exist. See `guide.rs` for why.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Deserialize;

const API_JSON: &str = include_str!("../../ingame/generated/api.json");

static API: LazyLock<Api> =
    LazyLock::new(|| serde_json::from_str(API_JSON).expect("our own build wrote this"));

#[derive(Deserialize)]
struct Api {
    early: Pages,
    late: Pages,
}

#[derive(Deserialize)]
struct Pages {
    index: String,
    pages: BTreeMap<String, String>,
}

/// The most suggestions to make for a name that isn't there.
const SUGGESTIONS: usize = 5;

/// A function, group or type, or the list of them if there's no name. The error
/// is for a model.
pub(crate) fn read(name: Option<&str>, late_game: bool) -> Result<String, String> {
    let Pages { index, pages } = if late_game { &API.late } else { &API.early };
    let Some(asked) = name else {
        return Ok(index.clone());
    };
    let name = asked.trim().trim_end_matches("()");
    let name = name.strip_prefix("ns.").unwrap_or(name);
    if let Some(page) = pages.get(name) {
        return Ok(page.clone());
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
