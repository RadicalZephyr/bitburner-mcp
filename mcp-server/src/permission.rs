//! Asking the player, in the game, whether the model may do more than its
//! session's tier. The answer comes from a dialog that a model can't click, and
//! the game keeps it with the save.

use serde::Deserialize;
use serde_json::json;

use crate::catalog::Tier;
use crate::game::Game;

/// Starts the description of a tool that may need permission. The dialog is in
/// the game, and the player is looking at the chat. At the end of a long
/// description, a model overlooked it, and then told the player that the dialog
/// was about something else.
pub(crate) const NOTICE: &str = "Before you call this for the first time, tell the player what you \
                                 want to do, that a question will appear in the game, and to click \
                                 Yes there if they want this. It asks whether you may change \
                                 things in their game from now on, not only this once. The call \
                                 waits for their answer, unless they've allowed it before.\n\n";

/// What the game says about the question. `ingame/src/tools/ask_permission.ts`
/// has the same.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Allowed,
    Refused,
    /// It's still on the screen, and a yes counts from then on.
    Waiting,
}

/// Make sure the player allows what `tier` can do. The error is for the model.
pub(crate) async fn ask(game: &Game, tier: Tier, client: Option<&str>) -> Result<(), String> {
    let args = json!({"tier": tier.to_string(), "app": app_name(client)});
    let answer = game
        .call("ask_permission", args)
        .await
        .map_err(|err| err.to_string())?;
    let outcome = serde_json::from_value(answer)
        .map_err(|err| format!("The game's answer about permission makes no sense: {err}"))?;
    match outcome {
        Outcome::Allowed => Ok(()),
        Outcome::Refused => Err(
            "The game asked the player whether to allow this, and they said \
                                 no. Nothing happened. Don't try again unless they bring it up. \
                                 Help them do it themselves instead."
                .to_owned(),
        ),
        Outcome::Waiting => Err(
            "Nothing happened yet. The game is showing the player a question, \
                                 whether to allow this, and they haven't answered. They may not \
                                 have noticed. Tell them to look at the game and click Yes or No, \
                                 and wait until they say they have. Then call this again."
                .to_owned(),
        ),
    }
}

/// What to call the client in the dialog. They're named for programs, like
/// `claude-ai`.
pub(crate) fn app_name(client: Option<&str>) -> String {
    let name: String = client
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(40)
        .collect();
    let name = name.trim();
    if name.to_lowercase().starts_with("claude") {
        "Claude".to_owned()
    } else if name.is_empty() {
        "Your AI app".to_owned()
    } else {
        name.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_apps_for_people() {
        assert_eq!(app_name(Some("claude-ai")), "Claude");
        assert_eq!(app_name(Some("Cursor")), "Cursor");
        assert_eq!(app_name(Some("a\n\nb")), "ab");
        assert_eq!(app_name(Some(" \n")), "Your AI app");
        assert_eq!(app_name(None), "Your AI app");
    }
}
