//! How the player wants to be helped: asked once, and remembered on this computer.

mod common;

use std::collections::HashSet;

use bitburner_mcp::DaemonOptions;
use serde_json::{Value, json};

use common::{Client, Daemon, error_text, new_folder, options, result_text};

const PROGRAMMING: [&str; 3] = ["never", "a little", "comfortable"];
const SCRIPTS: [&str; 3] = ["teach me", "write them with me", "write them for me"];

/// What it returns when there's something left to ask.
const ASKS: &str = "find out how they want to play";

async fn play_style(client: &mut Client, args: Value) -> String {
    let response = client.call("play_style", args).await;
    assert_ne!(response["result"]["isError"], true, "{response}");
    result_text(&response).to_owned()
}

#[tokio::test]
async fn asks_first_and_then_remembers() {
    let folder = new_folder();
    let options = || DaemonOptions {
        folder: folder.clone(),
        ..options()
    };
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let questions = play_style(&mut client, json!({})).await;
    assert!(questions.contains(ASKS), "{questions}");
    assert!(questions.contains("programmed before"), "{questions}");
    assert!(questions.contains("learn to write"), "{questions}");

    let answers = json!({"programming": "never", "scripts": "write them for me"});
    let advice = play_style(&mut client, answers).await;
    assert!(advice.contains("never programmed"), "{advice}");
    assert!(advice.contains("about/tutorial"), "{advice}");

    // Another session, and then another daemon.
    let mut other = Client::spawn(daemon.addr);
    let remembered = play_style(&mut other, json!({})).await;
    assert!(remembered.ends_with(&advice), "{remembered}");
    // It may be out of date, and only the model knows what they said since.
    assert!(remembered.starts_with("Saved from"), "{remembered}");
    assert!(!advice.contains("Saved from"), "{advice}");
    let daemon = daemon.restart(options()).await;
    let mut later = Client::spawn(daemon.addr);
    assert_eq!(play_style(&mut later, json!({})).await, remembered);
}

#[tokio::test]
async fn answers_can_come_one_at_a_time_and_change() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let rest = play_style(&mut client, json!({"programming": "never"})).await;
    assert!(rest.contains(ASKS), "{rest}");
    assert!(!rest.contains("programmed before"), "{rest}");

    let writes = play_style(&mut client, json!({"scripts": "write them for me"})).await;
    assert!(writes.contains("never programmed"), "{writes}");

    let teaches = play_style(&mut client, json!({"scripts": "teach me"})).await;
    assert!(teaches.contains("never programmed"), "{teaches}");
    assert_ne!(teaches, writes);
}

#[tokio::test]
async fn every_combination_has_its_own_advice() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let mut advice = HashSet::new();
    for programming in PROGRAMMING {
        for scripts in SCRIPTS {
            let answers = json!({"programming": programming, "scripts": scripts});
            advice.insert(play_style(&mut client, answers).await);
        }
    }

    assert_eq!(advice.len(), 9);
    assert!(advice.iter().all(|text| !text.contains(ASKS)));
}

#[tokio::test]
async fn a_damaged_file_means_asking_again() {
    let options = options();
    let folder = options.folder.clone();
    let daemon = Daemon::start(options).await;
    let mut client = Client::spawn(daemon.addr);
    let answers = json!({"programming": "never", "scripts": "teach me"});
    let advice = play_style(&mut client, answers.clone()).await;

    for damage in [
        "",
        "{\"programming\": \"nev",
        "{\"programming\": \"expert\"}",
    ] {
        std::fs::write(folder.join("play_style.json"), damage).expect("writing");
        let questions = play_style(&mut client, json!({})).await;
        assert!(questions.contains(ASKS), "{damage}: {questions}");
    }
    assert_eq!(play_style(&mut client, answers).await, advice);
}

#[tokio::test]
async fn other_answers_are_refused() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let response = client
        .call("play_style", json!({"programming": "expert"}))
        .await;

    let error = error_text(&response);
    assert!(error.contains("never, a little, comfortable"), "{error}");
}
