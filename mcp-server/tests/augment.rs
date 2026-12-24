//! Installing augmentations: one call from the client, while the game goes away
//! and comes back.

mod common;

use std::time::Duration;

use bitburner_mcp::{Cut, Session, Tier};
use serde_json::{Value, json};
use tokio::time::sleep;

use common::{Client, Daemon, FakeGame, error_text, meta, options, result_value};

async fn start(unasked: bool) -> (Daemon, Client, FakeGame) {
    let daemon = Daemon::start(options()).await;
    let session = Session {
        tier: Tier::Player,
        late_game: true,
        install_unasked: unasked,
        ..Session::default()
    };
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    let game = FakeGame::connected(daemon.addr).await;
    (daemon, client, game)
}

/// Ask for an install, and return what the game hears of it.
async fn ask(client: &mut Client, game: &mut FakeGame, args: Value) -> Value {
    let starts = args.get("then").is_some();
    client
        .send(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "install", "arguments": args, "_meta": meta()},
        }))
        .await;
    let call = if starts {
        game.receive_after_reading("export async function main() {}")
            .await
    } else {
        game.receive().await
    };
    assert_eq!(call["tool"], "install_augmentations");
    call
}

/// The next call, which has to be for this tool.
async fn call_for(game: &mut FakeGame, tool: &str) -> (u64, Value) {
    let call = game.receive().await;
    assert_eq!(call["tool"], tool, "{call}");
    (call["id"].as_u64().expect("an id"), call["args"].clone())
}

#[tokio::test]
async fn one_call_covers_the_whole_install() {
    let (daemon, mut client, mut game) = start(false).await;
    let args = json!({"then": "start.js", "args": ["money=1", 2], "wait_seconds": 5});
    let asked = ask(&mut client, &mut game, args).await["args"].clone();
    assert_eq!(asked["ask"], true);
    assert_eq!(asked["then"], "start.js");
    drop(game);

    // Only the bridge is there at first.
    let mut bridge = FakeGame::connected(daemon.addr).await;
    let (id, _) = call_for(&mut bridge, "installed").await;
    bridge
        .send(json!({"type": "error", "id": id, "code": "unknown_tool", "message": "wait"}))
        .await;
    // Nothing is running in the game now, but a restart would still cut it off.
    let refused = bitburner_mcp::stop(&daemon.addr.to_string(), Cut::Waits).await;
    assert!(refused.is_err());

    let mut game = FakeGame::connected(daemon.addr).await;
    let (id, args) = call_for(&mut game, "installed").await;
    assert_eq!(args["id"], asked["id"]);
    game.answer(id, json!({"installed": {"BitWire": 1}})).await;
    let (id, args) = call_for(&mut game, "run_script").await;
    assert_eq!(
        args,
        json!({"path": "start.js", "args": ["money=1", 2], "wait_seconds": 5})
    );
    game.answer(id, json!({"pid": 3})).await;

    assert_eq!(
        result_value(&client.receive().await),
        json!({"installed": {"BitWire": 1}, "then": {"pid": 3}})
    );
    bitburner_mcp::stop(&daemon.addr.to_string(), Cut::Waits)
        .await
        .expect("nothing is running any more");
}

#[tokio::test]
async fn the_setting_turns_the_question_off() {
    let (_daemon, mut client, mut game) = start(true).await;
    let call = ask(&mut client, &mut game, json!({})).await;
    assert_eq!(call["args"]["ask"], false);
}

#[tokio::test]
async fn the_model_can_not_turn_it_off() {
    let (_daemon, mut client, _game) = start(false).await;
    for name in ["ask", "id", "app"] {
        let refused = client.call("install", json!({name: false})).await;
        assert!(error_text(&refused).contains("There is no argument"));
    }
    for name in ["install_augmentations", "installed"] {
        let refused = client.call(name, json!({})).await;
        assert!(refused["error"].to_string().contains("Unknown tool"));
    }
}

#[tokio::test]
async fn says_why_nothing_was_installed() {
    for (outcome, expected) in [
        ("refused", "they said no"),
        ("unanswered", "didn't answer in time"),
    ] {
        let (_daemon, mut client, mut game) = start(false).await;
        let call = ask(&mut client, &mut game, json!({})).await;
        game.answer(call["id"].as_u64().unwrap(), json!(outcome))
            .await;
        let answer = client.receive().await;
        assert!(error_text(&answer).contains(expected), "{answer}");
    }

    // `mcp.js` was stopped by something else.
    let (daemon, mut client, mut game) = start(false).await;
    ask(&mut client, &mut game, json!({"then": "start.js"})).await;
    drop(game);
    let mut game = FakeGame::connected(daemon.addr).await;
    let (id, _) = call_for(&mut game, "installed").await;
    game.send(json!({
        "type": "error", "id": id, "code": "failed", "message": "so nothing was installed",
    }))
    .await;
    let answer = client.receive().await;
    assert_eq!(error_text(&answer), "so nothing was installed");
}

#[tokio::test]
async fn says_what_to_do_when_the_game_stays_away() {
    let (_daemon, mut client, mut game) = start(false).await;
    ask(&mut client, &mut game, json!({})).await;
    drop(game);

    // Tests give calls as long as a client's patience, so it takes two.
    sleep(Duration::from_secs(4)).await;
    let answer = client.receive().await;

    let error = error_text(&answer);
    assert!(error.contains("probably installed"), "{error}");
    assert!(error.contains("Don't install again"), "{error}");
    assert!(error.contains("run mcp/mcp.js"), "{error}");
}

#[tokio::test]
async fn new_players_do_not_have_it() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn_as(daemon.addr, Tier::Player);
    let list = client
        .request("tools/list", json!({"_meta": meta()}))
        .await
        .to_string();
    assert!(!list.contains("\"install\""));
    let refused = client.call("install", json!({})).await;
    assert!(refused["error"].to_string().contains("Unknown tool"));
}
