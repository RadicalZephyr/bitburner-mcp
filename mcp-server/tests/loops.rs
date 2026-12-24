//! Scripts that would freeze the game: refused before they start, and noted when
//! they're saved.

mod common;

use bitburner_mcp::{Session, Tier};
use serde_json::{Value, json};

use common::{Client, Daemon, FakeGame, error_text, folder, meta, options, result_text};

const BAD: &str = "export async function main(ns) {\n  while (true) {}\n}";
const FINE: &str = "export async function main(ns) {\n  while (true) await ns.sleep(5);\n}";

async fn start(session: Session) -> (Daemon, Client, FakeGame) {
    let daemon = Daemon::start(options()).await;
    let session = Session {
        tier: Tier::Player,
        late_game: true,
        ..session
    };
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    let game = FakeGame::connected(daemon.addr).await;
    (daemon, client, game)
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

/// The text that comes after the answer.
fn note(answer: &Value) -> Option<&str> {
    answer["result"]["content"][1]["text"].as_str()
}

#[tokio::test]
async fn does_not_start_a_script_that_would_freeze_the_game() {
    for (tool, args) in [
        ("run_script", json!({"path": "bad.js", "replace": true})),
        ("install", json!({"then": "bad.js"})),
    ] {
        let (_daemon, mut client, mut game) = start(Session::default()).await;
        request(&mut client, tool, args).await;
        let read = game.receive().await;
        assert_eq!(read["tool"], "read_file");
        assert_eq!(read["args"], json!({"path": "bad.js"}));
        game.answer(read["id"].as_u64().unwrap(), json!(BAD)).await;

        let error = error_text(&client.receive().await);
        assert!(error.contains("`bad.js` wasn't started"), "{error}");
        assert!(error.contains("loop in line 2"), "{error}");
        assert!(error.contains("// @ignore-infinite"), "{error}");
        // Nothing else has reached the game.
        request(&mut client, "player", json!({})).await;
        game.receive_call().await;
    }
}

#[tokio::test]
async fn does_not_run_code_that_would_freeze_the_game() {
    let (_daemon, mut client, mut game) = start(Session::default()).await;
    let refused = client.call("run_code", json!({"code": "while (true) ns.hack('x');"}));
    let error = error_text(&refused.await);
    assert!(error.contains("The code wasn't run"), "{error}");
    assert!(error.contains("line 1"), "{error}");

    let code = "// @ignore-infinite\nwhile (true) {}";
    request(&mut client, "run_code", json!({"code": code})).await;
    assert_eq!(game.receive().await["args"]["code"], code);
}

#[tokio::test]
async fn starts_the_others() {
    // Not everything can be read, and then the tool says what's wrong.
    for code in [Some(FINE), Some("not a script {"), None] {
        let (_daemon, mut client, mut game) = start(Session::default()).await;
        request(&mut client, "run_script", json!({"path": "a.js"})).await;
        let read = game.receive().await;
        let id = read["id"].as_u64().unwrap();
        match code {
            Some(code) => game.answer(id, json!(code)).await,
            None => {
                game.send(json!({
                    "type": "error", "id": id, "code": "failed", "message": "There is no a.js",
                }))
                .await;
            }
        }
        assert_eq!(game.receive().await["tool"], "run_script");
    }
}

#[tokio::test]
async fn notes_it_when_saving() {
    for (code, noted) in [(BAD, true), (FINE, false)] {
        let (_daemon, mut client, mut game) = start(Session::default()).await;
        let args = json!({"path": "a.js", "content": code});
        request(&mut client, "write_file", args).await;
        let id = game.receive().await["id"].as_u64().unwrap();
        game.answer(id, json!("written")).await;

        let answer = client.receive().await;
        assert_eq!(result_text(&answer), "written");
        assert_eq!(note(&answer).is_some(), noted, "{answer}");
        if noted {
            assert!(note(&answer).unwrap().contains("`a.js` is saved, but"));
        }
    }
}

#[tokio::test]
async fn notes_it_for_the_scripts_folder() {
    for sync in [false, true] {
        let scripts = folder(&format!("loops-{sync}"));
        for entry in std::fs::read_dir(&scripts).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                std::fs::remove_dir_all(path).unwrap();
            } else {
                std::fs::remove_file(path).unwrap();
            }
        }
        std::fs::write(scripts.join("bad.js"), BAD).unwrap();
        let (_daemon, mut client, mut game) = start(Session {
            scripts: Some(scripts),
            sync,
            ..Session::default()
        })
        .await;
        if sync {
            request(&mut client, "player", json!({})).await;
        } else {
            request(&mut client, "push_script", json!({"path": "bad.js"})).await;
        }
        let write = game.receive().await;
        assert_eq!(write["tool"], "write_file");
        game.answer(write["id"].as_u64().unwrap(), json!(1)).await;
        if sync {
            let id = game.receive_call().await;
            game.answer(id, json!(1)).await;
        }

        let answer = client.receive().await;
        let note = note(&answer).expect("a note");
        assert!(note.contains("`bad.js` is saved, but"), "{note}");
    }
}
