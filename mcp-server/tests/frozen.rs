//! A game that doesn't respond, because a script never pauses. It stays
//! connected, and what it's sent waits for it.

mod common;

use std::time::Duration;

use bitburner_mcp::{DaemonOptions, Session, Tier};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep};

use common::{Client, Daemon, FakeGame, VERSION, error_text, meta, options, result_text};

const SILENCE: Duration = Duration::from_millis(400);
const LONG_SILENCE: Duration = Duration::from_millis(1500);

async fn start() -> (Daemon, Client, FakeGame) {
    let daemon = Daemon::start(DaemonOptions {
        silence: SILENCE,
        long_silence: LONG_SILENCE,
        ..options()
    })
    .await;
    let session = Session {
        tier: Tier::Player,
        ..Session::default()
    };
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    let game = FakeGame::connected(daemon.addr).await;
    (daemon, client, game)
}

/// Start a script that the game freezes on, and return the error.
async fn freeze(client: &mut Client, game: &mut FakeGame) -> String {
    request(client, "run_script", json!({"path": "bad.js"})).await;
    let call = game.receive_after_reading("not that we could see").await;
    assert_eq!(call["tool"], "run_script");
    error_text(&client.receive().await)
}

async fn request(client: &mut Client, tool: &str, args: Value) {
    client
        .send(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool, "arguments": args, "_meta": meta()},
        }))
        .await;
}

/// Let the game catch up, like it does when it comes back, and return the calls
/// that were waiting for it.
async fn catch_up(game: &mut FakeGame) -> Vec<Value> {
    game.send(json!({"type": "pong"})).await;
    let mut calls = Vec::new();
    while let Ok(frame) = tokio::time::timeout(SILENCE / 2, game.receive_any()).await {
        if frame["type"] == "call" {
            calls.push(frame);
        }
    }
    calls
}

#[tokio::test]
async fn says_that_the_game_froze_and_what_to_do() {
    let (_daemon, mut client, mut game) = start().await;

    let began = Instant::now();
    let error = freeze(&mut client, &mut game).await;

    assert!(began.elapsed() < LONG_SILENCE, "{:?}", began.elapsed());
    for expected in [
        "isn't responding",
        "It got `run_script` before that, so that may have happened",
        "started from here was `bad.js`",
        "Reload & Kill All Scripts",
        "not to just reload",
        "run mcp/mcp.js ws://localhost:",
        "before its loop is fixed",
    ] {
        assert!(error.contains(expected), "{expected}: {error}");
    }
    assert!(!error.contains("noScripts"), "that's for browsers: {error}");
}

#[tokio::test]
async fn sends_nothing_to_a_frozen_game() {
    let (_daemon, mut client, mut game) = start().await;
    freeze(&mut client, &mut game).await;

    let began = Instant::now();
    for _ in 0..3 {
        let error = client.call("run_script", json!({"path": "bad.js"})).await;
        let error = error_text(&error);
        assert!(
            error.contains("wasn't sent, and nothing happened"),
            "{error}"
        );
    }

    // We know already, so there's no waiting.
    assert!(began.elapsed() < SILENCE, "{:?}", began.elapsed());
    assert_eq!(catch_up(&mut game).await, Vec::<Value>::new());
}

#[tokio::test]
async fn browsers_get_other_steps() {
    let (daemon, mut client, _game) = start().await;
    let mut game = FakeGame::dial(daemon.addr, "https://bitburner-official.github.io")
        .await
        .expect("should connect");
    game.send(json!({"type": "hello", "version": VERSION}))
        .await;
    game.receive().await;

    let error = freeze(&mut client, &mut game).await;

    assert!(error.contains("https://bitburner-official.github.io/?noScripts"));
    assert!(!error.contains("Steam"), "{error}");
}

#[tokio::test]
async fn a_game_that_comes_back_works_again_and_says_so_once() {
    let (_daemon, mut client, mut game) = start().await;
    freeze(&mut client, &mut game).await;
    catch_up(&mut game).await;

    for notes in [1, 0] {
        request(&mut client, "player", json!({})).await;
        let id = game.receive_call().await;
        game.answer(id, json!(1)).await;
        let answer = client.receive().await.to_string();
        assert_eq!(
            answer.matches("came back by itself").count(),
            notes,
            "{answer}"
        );
        let hidden = answer.matches("hidden for a long time").count();
        assert_eq!(hidden, notes, "{answer}");
    }
}

#[tokio::test]
async fn a_game_that_came_back_before_is_slow_until_it_restarts() {
    let (daemon, mut client, mut game) = start().await;
    let first = freeze(&mut client, &mut game).await;
    assert!(first.contains("may only be busy"), "{first}");
    catch_up(&mut game).await;

    let second = freeze(&mut client, &mut game).await;
    assert!(second.contains("It's slow, and not stuck"), "{second}");
    assert!(
        second.contains("in the last ten minutes, and came back."),
        "{second}"
    );

    drop(game);
    let mut game = FakeGame::connected(daemon.addr).await;
    let restarted = freeze(&mut client, &mut game).await;
    assert!(restarted.contains("may only be busy"), "{restarted}");
}

#[tokio::test]
async fn after_a_restart_the_loop_comes_first() {
    let (daemon, mut client, mut game) = start().await;
    freeze(&mut client, &mut game).await;
    drop(game);
    sleep(Duration::from_millis(100)).await;

    // They're on it, so this isn't the text for someone new.
    let error = error_text(&client.call("player", json!({})).await);
    assert!(error.contains("probably restarting it"), "{error}");
    assert!(error.contains("run mcp/mcp.js"), "{error}");
    assert!(!error.contains("tutorial"), "{error}");

    let mut game = FakeGame::connected(daemon.addr).await;
    request(&mut client, "player", json!({})).await;
    let id = game.receive_call().await;
    game.answer(id, json!(1)).await;
    let answer = client.receive().await;
    assert_eq!(result_text(&answer), "1");
    let note = answer["result"]["content"][1]["text"]
        .as_str()
        .expect("a note");
    assert!(note.contains("the game froze"), "{note}");
    assert!(note.contains("`bad.js`"), "{note}");
    assert!(
        note.contains("Before you or the player start any script again"),
        "{note}"
    );
}

#[tokio::test]
async fn waiting_and_rescuing_have_more_patience() {
    for (tool, args) in [
        ("watch", json!({})),
        ("stop_script", json!({"path": "busy.js"})),
    ] {
        let (_daemon, mut client, mut game) = start().await;
        request(&mut client, tool, args).await;
        // Busy for longer than other calls would wait, before it even gets it.
        sleep(SILENCE * 2).await;
        let call = game.receive().await;
        assert_eq!(call["tool"], tool);
        // And again while it's running.
        sleep(SILENCE * 2).await;
        game.answer(call["id"].as_u64().unwrap(), json!("done"))
            .await;
        assert_eq!(result_text(&client.receive().await), "done");
    }
}

#[tokio::test]
async fn waiting_ends_when_the_game_stays_frozen() {
    let (_daemon, mut client, mut game) = start().await;
    request(&mut client, "watch", json!({})).await;
    game.receive().await;

    let error = error_text(&client.receive().await);

    assert!(error.contains("isn't responding"), "{error}");
    assert!(error.contains("only reads, so nothing is lost"), "{error}");
}

#[tokio::test]
async fn a_slow_call_in_a_game_that_responds_is_left_alone() {
    let (_daemon, mut client, mut game) = start().await;
    request(&mut client, "run_code", json!({"code": "1"})).await;
    let id = game.receive().await["id"].as_u64().unwrap();
    // It answers whenever it's asked.
    let alive = tokio::time::timeout(SILENCE * 3, game.receive()).await;
    assert!(alive.is_err(), "{alive:?}");

    game.answer(id, json!("done")).await;

    assert_eq!(result_text(&client.receive().await), "done");
}
