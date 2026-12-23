//! Tools above the session's tier, which need the player's permission.

mod common;

use bitburner_mcp::{Session, Tier};
use serde_json::{Value, json};

use common::{Client, Daemon, FakeGame, error_text, folder, meta, options, result_text};

async fn start(session: Session) -> (Daemon, Client, FakeGame) {
    let daemon = Daemon::start(options()).await;
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    let game = FakeGame::connected(daemon.addr).await;
    (daemon, client, game)
}

fn may_ask(tier: Tier) -> Session {
    Session {
        may_ask: Some(tier),
        ..Session::default()
    }
}

/// Answer the next call, which has to be `tool`, and return its arguments.
async fn answer(game: &mut FakeGame, tool: &str, value: Value) -> Value {
    let frame = game.receive().await;
    assert_eq!(frame["tool"], tool, "{frame}");
    let id = frame["id"].as_u64().expect("an id");
    game.answer(id, value).await;
    frame["args"].clone()
}

async fn tools(client: &mut Client) -> Vec<String> {
    let list = client.request("tools/list", json!({"_meta": meta()})).await;
    let tools = list["result"]["tools"].as_array().expect("tools");
    let name = |tool: &Value| tool["name"].as_str().expect("a name").to_owned();
    tools.iter().map(name).collect()
}

#[tokio::test]
async fn a_yes_lets_the_call_through() {
    let (_daemon, mut client, mut game) = start(may_ask(Tier::Player)).await;

    let (response, ()) = tokio::join!(
        client.call("run_code", json!({"code": "return 1"})),
        async {
            let asked = answer(&mut game, "ask_permission", json!("allowed")).await;
            assert_eq!(asked, json!({"tier": "player", "app": "test"}));
            answer(&mut game, "run_code", json!("it ran")).await;
        }
    );

    assert_eq!(result_text(&response), "it ran");
}

#[tokio::test]
async fn anything_else_stops_it() {
    let (_daemon, mut client, mut game) = start(may_ask(Tier::Player)).await;
    let args = json!({"path": "a.js", "content": ""});

    for (outcome, says) in [
        ("refused", "said no"),
        ("waiting", "look at the game"),
        ("nonsense", "makes no sense"),
    ] {
        let (response, asked) = tokio::join!(
            client.call("write_file", args.clone()),
            answer(&mut game, "ask_permission", json!(outcome)),
        );
        assert_eq!(asked["tier"], "writer");
        let error = error_text(&response);
        assert!(error.contains(says), "{outcome}: {error}");
    }

    // None of those wrote anything, or this wouldn't be the next call.
    let (_, _) = tokio::join!(
        client.call("player", json!({})),
        answer(&mut game, "player", json!({})),
    );
}

#[tokio::test]
async fn nobody_is_asked_about_what_the_tier_already_has() {
    let session = Session {
        tier: Tier::Writer,
        ..may_ask(Tier::Player)
    };
    let (_daemon, mut client, mut game) = start(session).await;

    let args = json!({"path": "a.js", "content": ""});
    let (response, _) = tokio::join!(
        client.call("write_file", args),
        answer(&mut game, "write_file", json!("written")),
    );

    assert_eq!(result_text(&response), "written");
}

#[tokio::test]
async fn a_script_from_the_folder_needs_it_too() {
    let session = Session {
        scripts: Some(folder("permission")),
        ..may_ask(Tier::Writer)
    };
    let (_daemon, mut client, mut game) = start(session).await;

    let (response, _) = tokio::join!(
        client.call("push_script", json!({"path": "hack.js"})),
        answer(&mut game, "ask_permission", json!("refused")),
    );

    assert!(error_text(&response).contains("said no"), "{response}");
}

#[tokio::test]
async fn what_it_may_not_ask_for_stays_hidden() {
    let (_daemon, mut client, _game) = start(may_ask(Tier::Writer)).await;

    let tools = tools(&mut client).await;
    assert!(tools.contains(&"write_file".to_owned()), "{tools:?}");
    assert!(!tools.contains(&"run_code".to_owned()), "{tools:?}");
    // The question is ours to ask.
    assert!(!tools.contains(&"ask_permission".to_owned()), "{tools:?}");

    for tool in ["run_code", "ask_permission"] {
        let response = client.call(tool, json!({"tier": "player"})).await;
        assert_eq!(response["error"]["code"], -32602, "{response}");
    }
}

/// The player is looking at the chat, so someone has to tell them.
#[tokio::test]
async fn the_model_knows_which_tools_make_the_game_ask() {
    let session = Session {
        tier: Tier::Writer,
        ..may_ask(Tier::Player)
    };
    let (_daemon, mut client, _game) = start(session).await;

    let list = client.request("tools/list", json!({"_meta": meta()})).await;

    for tool in list["result"]["tools"].as_array().expect("tools") {
        let description = tool["description"].as_str().expect("a description");
        let asks = ["run_script", "stop_script", "run_code"]
            .contains(&tool["name"].as_str().expect("a name"));
        assert_eq!(
            description.contains("a question will appear in the game"),
            asks,
            "{description}"
        );
    }
}
