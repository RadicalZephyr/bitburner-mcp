//! `push_script`, and that it reads nothing outside the folder it was given.

mod common;

use std::path::{Path, PathBuf};
use std::process::Command;

use bitburner_mcp::{Session, Tier};
use serde_json::{Value, json};

use common::{Client, Daemon, FakeGame, error_text, meta, options, result_value};

/// A fresh folder. The name needs escaping on its way to the daemon.
fn folder(name: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&root);
    let scripts = root.join("my scripts & notes=ü");
    std::fs::create_dir_all(scripts.join("lib")).expect("a folder");
    std::fs::write(root.join("secret.js"), "secret").expect("a file");
    std::fs::write(scripts.join("hack.js"), "hack()\n").expect("a file");
    std::fs::write(scripts.join("lib/net.js"), "\"net\"").expect("a file");
    std::fs::write(scripts.join("photo.png"), "png").expect("a file");
    std::fs::write(scripts.join("binary.js"), [0xff, 0xfe]).expect("a file");
    scripts
}

async fn start(tier: Tier, scripts: Option<PathBuf>) -> (Daemon, FakeGame, Client) {
    let daemon = Daemon::start(options()).await;
    let game = FakeGame::connected(daemon.addr).await;
    let session = Session {
        tier,
        scripts,
        ..Session::default()
    };
    let client = Client::spawn_with(daemon.addr, session, || Ok(()));
    (daemon, game, client)
}

/// Push something, and return what the game was asked to do and the response.
async fn push(client: &mut Client, game: &mut FakeGame, args: Value) -> (Value, Value) {
    let (response, call) = tokio::join!(client.call("push_script", args), async {
        let call = game.receive().await;
        let id = call["id"].as_u64().expect("an id");
        game.answer(id, json!({"replaced": false})).await;
        call
    });
    (call, response)
}

#[tokio::test]
async fn the_game_writes_the_file_at_the_same_path() {
    let scripts = folder("same_path");
    let (_daemon, mut game, mut client) = start(Tier::Writer, Some(scripts)).await;

    let (call, response) = push(&mut client, &mut game, json!({"path": "lib/net.js"})).await;
    assert_eq!(call["tool"], "write_file");
    assert_eq!(
        call["args"],
        json!({"path": "lib/net.js", "content": "\"net\""})
    );
    assert_eq!(result_value(&response), json!({"replaced": false}));

    let args = json!({"path": "hack.js", "replace": true});
    let (call, _) = push(&mut client, &mut game, args).await;
    assert_eq!(
        call["args"],
        json!({"path": "hack.js", "content": "hack()\n", "replace": true})
    );
}

#[tokio::test]
async fn it_sends_the_file_as_it_is_now() {
    let scripts = folder("as_it_is_now");
    let (_daemon, mut game, mut client) = start(Tier::Writer, Some(scripts.clone())).await;
    push(&mut client, &mut game, json!({"path": "hack.js"})).await;

    std::fs::write(scripts.join("hack.js"), "changed").expect("a file");

    let (call, _) = push(&mut client, &mut game, json!({"path": "hack.js"})).await;
    assert_eq!(call["args"]["content"], "changed");
}

#[tokio::test]
async fn nothing_else_can_be_read() {
    let scripts = folder("nothing_else");
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink("../secret.js", scripts.join("link.js")).expect("a link");
        symlink("..", scripts.join("up")).expect("a link");
    }
    let absolute = scripts.join("hack.js").to_str().unwrap().to_owned();
    let (_daemon, mut game, mut client) = start(Tier::Writer, Some(scripts)).await;

    let mut cases = vec![
        ("../secret.js", "isn't a path inside"),
        ("lib/../../secret.js", "isn't a path inside"),
        ("./hack.js", "isn't a path inside"),
        ("..\\secret.js", "isn't a path inside"),
        ("", "isn't a path inside"),
        (&absolute, "isn't a path inside"),
        ("photo.png", "doesn't take files like"),
        ("lib", "doesn't take files like"),
        ("missing.js", "There is no missing.js"),
        ("binary.js", "couldn't be read as text"),
    ];
    if cfg!(unix) {
        cases.push(("link.js", "outside the scripts folder"));
        cases.push(("up/secret.js", "outside the scripts folder"));
    }
    for (path, problem) in cases {
        let response = client.call("push_script", json!({"path": path})).await;
        let error = error_text(&response);
        assert!(error.contains(problem), "{path}: {error}");
        assert!(!error.contains("secret\""), "{error}");
    }

    // The first thing the game hears of is a file that's fine.
    let (call, _) = push(&mut client, &mut game, json!({"path": "hack.js"})).await;
    assert_eq!(call["args"]["path"], "hack.js");
}

#[tokio::test]
async fn it_only_exists_for_a_writer_with_a_folder() {
    let scripts = folder("only_exists");
    for (tier, scripts, exists) in [
        (Tier::Writer, Some(scripts.clone()), true),
        (Tier::Player, Some(scripts.clone()), true),
        (Tier::Analyst, Some(scripts), false),
        (Tier::Player, None, false),
    ] {
        let (_daemon, _game, mut client) = start(tier, scripts).await;

        let list = client.request("tools/list", json!({"_meta": meta()})).await;
        let tools = list["result"]["tools"].as_array().expect("tools");
        assert_eq!(
            tools.iter().any(|tool| tool["name"] == "push_script"),
            exists
        );
        if !exists {
            let response = client.call("push_script", json!({"path": "hack.js"})).await;
            assert_eq!(response["error"]["message"], "Unknown tool: push_script");
        }
    }
}

#[test]
fn a_folder_that_is_not_there_stops_the_program() {
    let missing = folder("not_there").join("missing");

    let output = Command::new(env!("CARGO_BIN_EXE_bitburner-mcp"))
        .args(["--tier", "writer", "--scripts"])
        .arg(&missing)
        .output()
        .expect("should run");

    let error = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success());
    assert!(error.contains("finding the scripts folder"), "{error}");
}
