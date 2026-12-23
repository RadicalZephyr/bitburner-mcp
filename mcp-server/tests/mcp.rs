//! What an MCP client sees, tested as JSON lines on the wire. Nothing here
//! uses types from the MCP crate, so the tests survive replacing it.

mod common;

use bitburner_mcp::Tier;
use serde_json::{Value, json};

use common::{Client, Daemon, FakeGame, assert_works, error_text, meta, options};

/// What `tools/list` should show a tier: its part of `tools.json`, without
/// our own fields.
fn catalog(tiers: &[&str]) -> Value {
    let all: Vec<Value> =
        serde_json::from_str(include_str!("../../tools.json")).expect("tools.json should be JSON");
    all.into_iter()
        .filter_map(|mut tool| {
            tool.as_object_mut()?.remove("runs_in");
            tool.as_object_mut()?.remove("may_take_seconds");
            // These sessions don't have a scripts folder.
            if tool.get("needs").is_some() {
                return None;
            }
            // Nor are they for the late game.
            tool["inputSchema"]["properties"]
                .as_object_mut()?
                .retain(|_, property| property.get("needs").is_none());
            let tier = tool.as_object_mut()?.remove("tier")?;
            tiers.contains(&tier.as_str()?).then_some(tool)
        })
        .collect()
}

#[tokio::test]
async fn initialize_answers_with_our_name_and_tools() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let response = client.initialize("2025-11-25").await;

    let result = &response["result"];
    assert_eq!(result["protocolVersion"], "2025-11-25");
    assert_eq!(result["serverInfo"]["name"], "bitburner-mcp");
    assert!(result["capabilities"]["tools"].is_object(), "{response}");
}

#[tokio::test]
async fn initialize_for_a_version_without_a_handshake_is_negotiated_down() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let response = client.initialize("2026-07-28").await;

    assert_eq!(response["result"]["protocolVersion"], "2025-11-25");
}

#[tokio::test]
async fn tools_can_be_listed_without_a_handshake() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);

    let response = client.request("tools/list", json!({"_meta": meta()})).await;

    assert_eq!(response["result"]["tools"], catalog(&["analyst"]));
}

#[tokio::test]
async fn tools_list_is_the_catalog() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::connected(daemon.addr).await;

    let response = client.request("tools/list", json!({})).await;

    assert_eq!(response["result"]["tools"], catalog(&["analyst"]));
}

#[tokio::test]
async fn calling_a_tool_without_the_game_says_what_to_do() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::connected(daemon.addr).await;

    let response = client
        .request("tools/call", json!({"name": "player", "arguments": {}}))
        .await;

    let result = &response["result"];
    assert_eq!(result["isError"], true, "{response}");
    let text = result["content"][0]["text"].as_str().expect("text");
    assert!(text.starts_with("Bitburner isn't connected."), "{text}");
    // Without this, a model goes looking for what's wrong.
    assert!(text.contains("don't troubleshoot"), "{text}");
}

#[tokio::test]
async fn calling_an_unknown_tool_is_invalid_params() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::connected(daemon.addr).await;

    let response = client
        .request("tools/call", json!({"name": "nope", "arguments": {}}))
        .await;

    assert_eq!(response["error"]["code"], -32602, "{response}");
}

#[tokio::test]
async fn hanging_up_stops_the_shim_cleanly() {
    let daemon = Daemon::start(options()).await;
    let client = Client::connected(daemon.addr).await;

    client.close().await.expect("a clean exit");
}

#[tokio::test]
async fn hanging_up_before_the_handshake_is_clean_too() {
    let daemon = Daemon::start(options()).await;
    let client = Client::spawn(daemon.addr);

    client.close().await.expect("a clean exit");
}

#[tokio::test]
async fn an_analyst_can_not_tell_there_are_other_tools() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn_as(daemon.addr, Tier::Analyst);

    let hidden = client.call("run_code", json!({"code": ""})).await;
    let missing = client.call("no_code", json!({"code": ""})).await;

    assert_eq!(hidden["error"]["code"], -32602, "{hidden}");
    assert_eq!(hidden["error"]["message"], "Unknown tool: run_code");
    assert_eq!(missing["error"]["message"], "Unknown tool: no_code");
}

#[tokio::test]
async fn each_client_has_its_own_tier() {
    let daemon = Daemon::start(options()).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut analyst = Client::spawn_as(daemon.addr, Tier::Analyst);
    let mut writer = Client::spawn_as(daemon.addr, Tier::Writer);
    let mut player = Client::spawn_as(daemon.addr, Tier::Player);
    let list = json!({"_meta": meta()});

    let seen = analyst.request("tools/list", list.clone()).await;
    assert_eq!(seen["result"]["tools"], catalog(&["analyst"]));
    let seen = writer.request("tools/list", list.clone()).await;
    assert_eq!(seen["result"]["tools"], catalog(&["analyst", "writer"]));
    let seen = player.request("tools/list", list).await;
    let all = catalog(&["analyst", "writer", "player"]);
    assert_eq!(seen["result"]["tools"], all);

    assert_works(&mut player, &mut game).await;
    let (response, ()) = tokio::join!(
        player.call("run_code", json!({"code": "return 1"})),
        async {
            let call = game.receive().await;
            assert_eq!(call["tool"], "run_code");
            assert_eq!(call["args"], json!({"code": "return 1"}));
            game.answer(call["id"].as_u64().unwrap(), json!({"value": 1}))
                .await;
        }
    );
    assert_eq!(common::result_value(&response), json!({"value": 1}));
}

#[tokio::test]
async fn arguments_that_do_not_fit_never_reach_the_game() {
    let daemon = Daemon::start(options()).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut client = Client::spawn_as(daemon.addr, Tier::Player);

    for (args, problem) in [
        (json!({}), "`code` is missing."),
        (json!({"code": 1}), "`code` has to be a string."),
        (
            json!({"code": "", "extra": 1}),
            "There is no argument called `extra`.",
        ),
    ] {
        let response = client.call("run_code", args).await;
        assert_eq!(error_text(&response), problem);
    }

    for hosts in [json!("n00dles"), json!([1]), json!([["n00dles"]])] {
        let response = client.call("servers", json!({"hosts": hosts})).await;
        assert_eq!(
            error_text(&response),
            "`hosts` has to be a list of strings."
        );
    }

    let args = json!({"path": "a.js", "args": ["a", 1, true, null]});
    let response = client.call("run_script", args).await;
    assert_eq!(
        error_text(&response),
        "`args` has to be a list of strings or numbers or booleans."
    );

    // The first call the game sees is a good one.
    assert_works(&mut client, &mut game).await;
}

/// The promise each tier makes to the person, so moving a tool has to be
/// deliberate.
#[test]
fn each_tier_has_the_tools_it_promises() {
    let names = |tier: &str| -> Vec<String> {
        let tools = catalog(&[tier]);
        let tools = tools.as_array().expect("an array").iter();
        tools
            .map(|tool| tool["name"].as_str().expect("a name").to_owned())
            .collect()
    };

    assert_eq!(
        names("analyst"),
        [
            "play_style",
            "read_guide",
            "read_api",
            "player",
            "screen",
            "servers",
            "watch",
            "wait_until",
            "script_log",
            "list_files",
            "read_file",
            "check_ram"
        ]
    );
    assert_eq!(names("writer"), ["write_file"]);
    assert_eq!(names("player"), ["run_script", "stop_script", "run_code"]);
}
