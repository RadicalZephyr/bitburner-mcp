//! What an MCP client sees, tested as JSON lines on the wire. Nothing here
//! uses types from the MCP crate, so the tests survive replacing it.

use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{
    AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf, duplex,
    split,
};
use tokio::task::JoinHandle;
use tokio::time::timeout;

/// Long enough for a slow machine, short enough that a hang fails the test.
const PATIENCE: Duration = Duration::from_secs(5);

struct Client {
    to_server: WriteHalf<DuplexStream>,
    from_server: Lines<BufReader<ReadHalf<DuplexStream>>>,
    server: JoinHandle<anyhow::Result<()>>,
}

impl Client {
    fn spawn() -> Self {
        let (ours, theirs) = duplex(64 * 1024);
        let (reader, writer) = split(theirs);
        let server = tokio::spawn(bitburner_mcp::serve(reader, writer));
        let (from_server, to_server) = split(ours);
        Self {
            to_server,
            from_server: BufReader::new(from_server).lines(),
            server,
        }
    }

    /// A client that has finished the `2025-11-25` handshake.
    async fn connected() -> Self {
        let mut client = Self::spawn();
        client.initialize("2025-11-25").await;
        client
            .send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
            .await;
        client
    }

    async fn send(&mut self, message: Value) {
        self.to_server
            .write_all(format!("{message}\n").as_bytes())
            .await
            .expect("server should be reading");
    }

    /// Send a request and return the response, which must carry the same id.
    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
            .await;
        let line = timeout(PATIENCE, self.from_server.next_line())
            .await
            .expect("server should answer in time")
            .expect("stream should be readable")
            .expect("server should not hang up");
        let response: Value = serde_json::from_str(&line).expect("server should write JSON");
        assert_eq!(response["id"], 1, "unexpected message: {response}");
        response
    }

    async fn initialize(&mut self, version: &str) -> Value {
        self.request(
            "initialize",
            json!({
                "protocolVersion": version,
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "0"},
            }),
        )
        .await
    }

    /// Hang up, and return what `serve` returned.
    async fn close(self) -> anyhow::Result<()> {
        drop((self.to_server, self.from_server));
        timeout(PATIENCE, self.server)
            .await
            .expect("server should stop in time")
            .expect("server should not panic")
    }
}

fn catalog() -> Value {
    serde_json::from_str(include_str!("../../tools.json")).expect("tools.json should be JSON")
}

#[tokio::test]
async fn initialize_answers_with_our_name_and_tools() {
    let mut client = Client::spawn();

    let response = client.initialize("2025-11-25").await;

    let result = &response["result"];
    assert_eq!(result["protocolVersion"], "2025-11-25");
    assert_eq!(result["serverInfo"]["name"], "bitburner-mcp");
    assert!(result["capabilities"]["tools"].is_object(), "{response}");
}

#[tokio::test]
async fn initialize_for_a_version_without_a_handshake_is_negotiated_down() {
    let mut client = Client::spawn();

    let response = client.initialize("2026-07-28").await;

    assert_eq!(response["result"]["protocolVersion"], "2025-11-25");
}

#[tokio::test]
async fn tools_can_be_listed_without_a_handshake() {
    let mut client = Client::spawn();

    let response = client
        .request(
            "tools/list",
            json!({"_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "0"},
                "io.modelcontextprotocol/clientCapabilities": {},
            }}),
        )
        .await;

    assert_eq!(response["result"]["tools"], catalog());
}

#[tokio::test]
async fn tools_list_is_the_catalog() {
    let mut client = Client::connected().await;

    let response = client.request("tools/list", json!({})).await;

    assert_eq!(response["result"]["tools"], catalog());
}

#[tokio::test]
async fn calling_a_tool_without_the_game_says_what_to_do() {
    let mut client = Client::connected().await;

    let response = client
        .request("tools/call", json!({"name": "player", "arguments": {}}))
        .await;

    let result = &response["result"];
    assert_eq!(result["isError"], true, "{response}");
    assert_eq!(
        result["content"][0]["text"],
        "Bitburner isn't connected. Open the game and run `mcp/mcp.js`, then try again."
    );
}

#[tokio::test]
async fn calling_an_unknown_tool_is_invalid_params() {
    let mut client = Client::connected().await;

    let response = client
        .request("tools/call", json!({"name": "nope", "arguments": {}}))
        .await;

    assert_eq!(response["error"]["code"], -32602, "{response}");
}

#[tokio::test]
async fn hanging_up_stops_the_server_cleanly() {
    let client = Client::connected().await;

    client.close().await.expect("a clean exit");
}

#[tokio::test]
async fn hanging_up_before_the_handshake_is_clean_too() {
    let client = Client::spawn();

    client.close().await.expect("a clean exit");
}
