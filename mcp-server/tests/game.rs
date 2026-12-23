//! The game protocol, tested with a real websocket playing the game and a
//! JSON-lines MCP client on the other side.

mod common;

use std::time::Duration;

use bitburner_mcp::{DaemonOptions, GameScript};
use serde_json::{Value, json};
use tokio::time::sleep;
use tokio_tungstenite::tungstenite::Error;

use common::{
    Client, Daemon, FakeGame, SCRIPT, STEAM, VERSION, assert_works, error_text, options,
    result_text,
};

async fn start_with(options: DaemonOptions) -> (Daemon, Client) {
    let daemon = Daemon::start(options).await;
    let client = Client::spawn(daemon.addr);
    (daemon, client)
}

async fn start() -> (Daemon, Client) {
    start_with(options()).await
}

#[tokio::test]
async fn a_call_reaches_the_game_and_its_result_comes_back() {
    let (daemon, mut client) = start().await;
    let mut game = FakeGame::connected(daemon.addr).await;

    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn answers_in_another_order_reach_the_right_calls() {
    let (daemon, mut client) = start().await;
    let mut game = FakeGame::connected(daemon.addr).await;
    client.start_call(10).await;
    let first = game.receive_call().await;
    client.start_call(11).await;
    let second = game.receive_call().await;

    game.answer(second, json!("second")).await;
    let response = client.receive().await;
    assert_eq!(response["id"], 11);
    assert_eq!(result_text(&response), "second");

    game.answer(first, json!("first")).await;
    let response = client.receive().await;
    assert_eq!(response["id"], 10);
    assert_eq!(result_text(&response), "first");
}

#[tokio::test]
async fn text_is_not_escaped() {
    let (daemon, mut client) = start().await;
    let mut game = FakeGame::connected(daemon.addr).await;
    client.start_call(1).await;
    let id = game.receive_call().await;

    game.answer(id, json!("line one\n\"line two\"")).await;

    let response = client.receive().await;
    assert_eq!(result_text(&response), "line one\n\"line two\"");
}

#[tokio::test]
async fn an_error_from_the_game_is_a_tool_error() {
    let (daemon, mut client) = start().await;
    let mut game = FakeGame::connected(daemon.addr).await;
    client.start_call(1).await;
    let id = game.receive_call().await;

    game.send(json!({"type": "error", "id": id, "code": "failed", "message": "out of RAM"}))
        .await;

    assert_eq!(error_text(&client.receive().await), "out of RAM");
}

#[tokio::test]
async fn a_call_waits_for_an_update_and_the_new_version_answers_it() {
    let (daemon, mut client) = start().await;
    let mut old = FakeGame::hello(daemon.addr, "0.0.0+old").await;
    assert_eq!(
        old.receive().await,
        json!({"type": "outdated", "version": VERSION, "script": SCRIPT})
    );
    client.start_call(1).await;
    // Long enough for the call to be waiting by the time the new one connects.
    sleep(Duration::from_millis(100)).await;

    let mut new = FakeGame::connected(daemon.addr).await;

    assert_eq!(old.receive().await, json!({"type": "replaced"}));
    old.hung_up().await;
    let id = new.receive_call().await;
    new.answer(id, json!("new")).await;
    assert_eq!(result_text(&client.receive().await), "new");
}

#[tokio::test]
async fn a_failed_update_says_why_until_it_works() {
    let (daemon, mut client) = start().await;
    let mut old = FakeGame::hello(daemon.addr, "0.0.0+old").await;
    assert_eq!(old.receive().await["type"], "outdated");
    client.start_call(1).await;

    old.send(json!({"type": "update_failed", "message": "Not enough RAM."}))
        .await;

    // Both the call that was waiting and the next one.
    let waiting = error_text(&client.receive().await);
    assert!(waiting.contains("Not enough RAM."), "{waiting}");
    let next = client.call_error().await;
    assert!(next.contains("Not enough RAM."), "{next}");

    let mut new = FakeGame::connected(daemon.addr).await;
    assert_eq!(old.receive().await["type"], "replaced");
    assert_works(&mut client, &mut new).await;
}

#[tokio::test]
async fn a_second_game_replaces_the_first() {
    let (daemon, mut client) = start().await;
    let mut first = FakeGame::connected(daemon.addr).await;

    let mut second = FakeGame::connected(daemon.addr).await;

    assert_eq!(first.receive().await, json!({"type": "replaced"}));
    first.hung_up().await;
    assert_works(&mut client, &mut second).await;
}

#[tokio::test]
async fn an_outdated_game_does_not_push_out_a_working_one() {
    let (daemon, mut client) = start().await;
    let mut working = FakeGame::connected(daemon.addr).await;

    let mut old = FakeGame::hello(daemon.addr, "0.0.0+old").await;

    assert_eq!(old.receive().await["type"], "outdated");
    assert_works(&mut client, &mut working).await;
}

#[tokio::test]
async fn a_disconnect_fails_the_call_in_flight() {
    let (daemon, mut client) = start().await;
    let mut game = FakeGame::connected(daemon.addr).await;
    client.start_call(1).await;
    game.receive_call().await;

    drop(game);

    let error = error_text(&client.receive().await);
    assert!(error.contains("may or may not have finished"), "{error}");
    assert!(error.contains("only reads or watches"), "{error}");
}

#[tokio::test]
async fn a_reconnected_game_works_in_the_same_session() {
    let (daemon, mut client) = start().await;
    drop(FakeGame::connected(daemon.addr).await);

    let mut game = FakeGame::connected(daemon.addr).await;

    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn a_call_that_takes_too_long_says_the_game_is_busy() {
    let (daemon, mut client) = start_with(DaemonOptions {
        call_timeout: Duration::from_millis(200),
        ..options()
    })
    .await;
    let mut game = FakeGame::connected(daemon.addr).await;
    client.start_call(1).await;
    let late = game.receive_call().await;

    let error = error_text(&client.receive().await);
    assert!(error.contains("still busy"), "{error}");

    // The late answer goes nowhere, and the next call gets its own.
    game.answer(late, json!("late")).await;
    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn watching_may_take_longer_than_other_calls() {
    let limit = Duration::from_millis(200);
    let daemon = Daemon::start(DaemonOptions {
        call_timeout: limit,
        ..options()
    })
    .await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut client = Client::spawn(daemon.addr);

    let (response, ()) = tokio::join!(client.call("watch", json!({"seconds": 1})), async {
        let call = game.receive().await;
        assert_eq!(call["tool"], "watch");
        sleep(limit * 3).await;
        game.answer(call["id"].as_u64().unwrap(), json!("done"))
            .await;
    });

    assert_eq!(result_text(&response), "done");
}

#[tokio::test]
async fn only_the_games_own_pages_may_connect() {
    let daemon = Daemon::start(options()).await;

    for origin in [STEAM, "https://bitburner-official.github.io"] {
        assert!(
            FakeGame::dial(daemon.addr, origin).await.is_ok(),
            "{origin}"
        );
    }
    for origin in ["https://example.com", "null"] {
        match FakeGame::dial(daemon.addr, origin).await {
            Err(Error::Http(response)) => assert_eq!(response.status(), 403, "{origin}"),
            Err(other) => panic!("{origin}: {other}"),
            Ok(_) => panic!("{origin} got in"),
        }
    }
}

#[test]
fn both_halves_have_the_same_version() {
    let release = env!("CARGO_PKG_VERSION");
    let package: Value =
        serde_json::from_str(include_str!("../../ingame/package.json")).expect("JSON");
    assert_eq!(package["version"], release);

    let script = GameScript::built_in().expect("a version on the first line");
    assert!(
        script.version().starts_with(&format!("{release}+")),
        "{}: is the build in ingame/ stale?",
        script.version()
    );
}
