//! `--sync`: the game has what's in the scripts folder before every call.

mod common;

use std::path::PathBuf;
use std::process::Command;

use bitburner_mcp::{Session, Tier};
use serde_json::json;

use common::{Client, Daemon, FakeGame, folder, meta, options};

/// What `binary.js` in the test folder has to say for itself.
const BINARY: &str = "binary.js wasn't synced: binary.js couldn't be read as text.";

async fn start(tier: Tier, scripts: PathBuf) -> (Daemon, Client) {
    let daemon = Daemon::start(options()).await;
    let session = Session {
        tier,
        scripts: Some(scripts),
        sync: true,
        ..Session::default()
    };
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    (daemon, client)
}

/// Call `player`. Returns the files the game was sent before that, and the
/// parts of the result. The game refuses to write `bad.js`.
async fn call(client: &mut Client, game: &mut FakeGame) -> (Vec<(String, String)>, Vec<String>) {
    let (response, files) = tokio::join!(client.call("player", json!({})), async {
        let mut files = Vec::new();
        loop {
            let call = game.receive().await;
            let id = call["id"].as_u64().expect("an id");
            if call["tool"] == "player" {
                game.answer(id, json!({"money": 1})).await;
                return files;
            }
            assert_eq!(call["tool"], "write_file");
            let args = &call["args"];
            assert_eq!(args["replace"], true);
            let text = |name: &str| args[name].as_str().expect("text").to_owned();
            if args["path"] == "bad.js" {
                game.send(json!({"type": "error", "id": id, "code": "failed", "message": "No."}))
                    .await;
            } else {
                game.answer(id, json!({})).await;
            }
            files.push((text("path"), text("content")));
        }
    });
    let content = response["result"]["content"].as_array().expect("content");
    let parts = content
        .iter()
        .map(|part| part["text"].as_str().expect("text").to_owned())
        .collect();
    (files, parts)
}

fn file(path: &str, content: &str) -> (String, String) {
    (path.to_owned(), content.to_owned())
}

const PLAYER: &str = r#"{"money":1}"#;

#[tokio::test]
async fn the_first_call_sends_everything_and_says_so() {
    let scripts = folder("sync_first");
    std::fs::create_dir(scripts.join(".git")).expect("a folder");
    std::fs::write(scripts.join(".git/hidden.js"), "").expect("a file");
    std::fs::write(scripts.join(".hidden.js"), "").expect("a file");
    #[cfg(unix)]
    std::os::unix::fs::symlink("../secret.js", scripts.join("link.js")).expect("a link");
    let (daemon, mut client) = start(Tier::Writer, scripts).await;
    let mut game = FakeGame::connected(daemon.addr).await;

    let (files, parts) = call(&mut client, &mut game).await;

    assert_eq!(
        files,
        [file("hack.js", "hack()\n"), file("lib/net.js", "\"net\"")]
    );
    let note = format!("Synced to the game before this call: hack.js, lib/net.js.\n{BINARY}");
    assert_eq!(parts, [PLAYER, &note]);
}

#[tokio::test]
async fn later_calls_only_send_what_changed() {
    let scripts = folder("sync_later");
    let (daemon, mut client) = start(Tier::Player, scripts.clone()).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    call(&mut client, &mut game).await;

    let (files, parts) = call(&mut client, &mut game).await;
    assert_eq!(files, []);
    assert_eq!(parts, [PLAYER]);

    std::fs::write(scripts.join("hack.js"), "changed").expect("a file");
    std::fs::write(scripts.join("new.txt"), "new").expect("a file");
    std::fs::remove_file(scripts.join("lib/net.js")).expect("a file");
    let (files, parts) = call(&mut client, &mut game).await;
    assert_eq!(files, [file("hack.js", "changed"), file("new.txt", "new")]);
    assert_eq!(
        parts[1],
        "Synced to the game before this call: hack.js, new.txt."
    );
}

#[tokio::test]
async fn a_game_that_reconnects_gets_everything_again() {
    let (daemon, mut client) = start(Tier::Writer, folder("sync_again")).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    call(&mut client, &mut game).await;

    let mut game = FakeGame::connected(daemon.addr).await;

    let (files, _) = call(&mut client, &mut game).await;
    assert_eq!(files.len(), 2);
}

#[tokio::test]
async fn a_file_the_game_refuses_is_reported_once_until_it_changes() {
    let scripts = folder("sync_refused");
    std::fs::remove_file(scripts.join("binary.js")).expect("a file");
    std::fs::write(scripts.join("bad.js"), "bad").expect("a file");
    let (daemon, mut client) = start(Tier::Writer, scripts.clone()).await;
    let mut game = FakeGame::connected(daemon.addr).await;

    let (files, parts) = call(&mut client, &mut game).await;
    assert_eq!(files.len(), 3);
    assert_eq!(parts[0], PLAYER);
    assert!(parts[1].ends_with("bad.js wasn't synced: No."), "{parts:?}");

    let (files, parts) = call(&mut client, &mut game).await;
    assert_eq!((files.len(), parts.len()), (0, 1));

    std::fs::write(scripts.join("bad.js"), "still bad").expect("a file");
    let (files, parts) = call(&mut client, &mut game).await;
    assert_eq!(files, [file("bad.js", "still bad")]);
    assert_eq!(parts[1], "bad.js wasn't synced: No.");
}

/// With only the bridge on the page, every file would fail the same way.
#[tokio::test]
async fn a_game_that_cannot_write_is_only_asked_once() {
    let scripts = folder("sync_bridge");
    std::fs::remove_file(scripts.join("binary.js")).expect("a file");
    let (daemon, mut client) = start(Tier::Writer, scripts).await;
    let mut game = FakeGame::connected(daemon.addr).await;

    client.start_call(1).await;
    let write = game.receive().await;
    assert_eq!(write["tool"], "write_file");
    game.send(
        json!({"type": "error", "id": write["id"], "code": "unknown_tool", "message": "Not now."}),
    )
    .await;
    let id = game.receive_call().await;
    game.answer(id, json!(1)).await;

    let response = client.receive().await;
    let content = response["result"]["content"].as_array().expect("content");
    assert_eq!(content.len(), 1, "{response}");
}

#[tokio::test]
async fn a_folder_that_went_away_does_not_stop_the_call() {
    let scripts = folder("sync_gone");
    let (daemon, mut client) = start(Tier::Writer, scripts.clone()).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    std::fs::remove_dir_all(scripts).expect("the folder");

    let (files, parts) = call(&mut client, &mut game).await;

    assert_eq!(files, []);
    assert_eq!(parts[0], PLAYER);
    assert!(parts[1].starts_with("Nothing was synced."), "{parts:?}");
}

#[tokio::test]
async fn without_a_game_only_the_call_complains() {
    let (_daemon, mut client) = start(Tier::Writer, folder("sync_no_game")).await;

    let response = client.call("player", json!({})).await;

    let content = response["result"]["content"].as_array().expect("content");
    assert_eq!(content.len(), 1, "{response}");
    let guide = client.call("read_guide", json!({})).await;
    assert_ne!(guide["result"]["isError"], true);
}

#[tokio::test]
async fn it_replaces_push_script_and_the_model_is_told() {
    let (_daemon, mut client) = start(Tier::Writer, folder("sync_told")).await;

    let list = client.request("tools/list", json!({"_meta": meta()})).await;
    assert!(!list.to_string().contains("push_script"));
    let discovered = client
        .request("server/discover", json!({"_meta": meta()}))
        .await;
    let instructions = &discovered["result"]["instructions"];
    let instructions = instructions.as_str().expect("instructions");
    assert!(instructions.contains("scripts folder"), "{instructions}");
    assert!(instructions.contains("read_guide"), "{instructions}");
}

#[tokio::test]
async fn an_analyst_never_syncs() {
    let (daemon, mut client) = start(Tier::Analyst, folder("sync_analyst")).await;
    let mut game = FakeGame::connected(daemon.addr).await;

    let (files, parts) = call(&mut client, &mut game).await;

    assert_eq!((files.len(), parts.len()), (0, 1));
}

#[test]
fn it_needs_a_folder_and_a_tier_that_writes() {
    let scripts = folder("sync_needs");
    let scripts = scripts.to_str().unwrap();
    for args in [
        vec!["--tier", "writer", "--sync"],
        vec!["--sync", "--scripts", scripts],
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_bitburner-mcp"))
            .args(args)
            .output()
            .expect("should run");
        let error = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success());
        assert!(error.contains("--sync needs"), "{error}");
    }
}
