//! What an MCP client sees, tested as JSON lines on the wire. Nothing here
//! uses types from the MCP crate, so the tests survive replacing it.

mod common;

use serde_json::{Value, json};

use common::{Client, Daemon, meta, options};

fn catalog() -> Value {
    serde_json::from_str(include_str!("../../tools.json")).expect("tools.json should be JSON")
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

    assert_eq!(response["result"]["tools"], catalog());
}

#[tokio::test]
async fn tools_list_is_the_catalog() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::connected(daemon.addr).await;

    let response = client.request("tools/list", json!({})).await;

    assert_eq!(response["result"]["tools"], catalog());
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
    assert_eq!(
        result["content"][0]["text"],
        "Bitburner isn't connected. Ask the player to open the game and run `mcp/mcp.js` in its \
         terminal. Only they can do that, so don't troubleshoot or retry: tell them, and wait \
         until they say it's running."
    );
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
