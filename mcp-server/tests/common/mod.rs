//! An MCP client that speaks JSON lines to `serve`.

// Each test file uses a different part of this.
#![allow(dead_code)]

use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{
    AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf, duplex,
    split,
};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use bitburner_mcp::Game;

/// Long enough for a slow machine, short enough that a hang fails the test.
pub const PATIENCE: Duration = Duration::from_secs(5);

pub struct Client {
    to_server: WriteHalf<DuplexStream>,
    from_server: Lines<BufReader<ReadHalf<DuplexStream>>>,
    server: JoinHandle<anyhow::Result<()>>,
}

impl Client {
    pub fn spawn(game: Game) -> Self {
        let (ours, theirs) = duplex(64 * 1024);
        let (reader, writer) = split(theirs);
        let server = tokio::spawn(bitburner_mcp::serve(reader, writer, game));
        let (from_server, to_server) = split(ours);
        Self {
            to_server,
            from_server: BufReader::new(from_server).lines(),
            server,
        }
    }

    /// A client that has finished the `2025-11-25` handshake.
    pub async fn connected(game: Game) -> Self {
        let mut client = Self::spawn(game);
        client.initialize("2025-11-25").await;
        client
            .send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
            .await;
        client
    }

    pub async fn send(&mut self, message: Value) {
        self.to_server
            .write_all(format!("{message}\n").as_bytes())
            .await
            .expect("server should be reading");
    }

    /// Send a request and return the response, which must carry the same id.
    pub async fn request(&mut self, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
            .await;
        let response = self.receive().await;
        assert_eq!(response["id"], 1, "unexpected message: {response}");
        response
    }

    pub async fn receive(&mut self) -> Value {
        let line = timeout(PATIENCE, self.from_server.next_line())
            .await
            .expect("server should answer in time")
            .expect("stream should be readable")
            .expect("server should not hang up");
        serde_json::from_str(&line).expect("server should write JSON")
    }

    /// Send a call to `player` without waiting for the answer.
    pub async fn start_call(&mut self, id: u64) {
        self.send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {"name": "player", "arguments": {}},
        }))
        .await;
    }

    /// Call `player` and return the text of its tool error.
    pub async fn call_error(&mut self) -> String {
        self.start_call(1).await;
        error_text(&self.receive().await)
    }

    pub async fn initialize(&mut self, version: &str) -> Value {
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
    pub async fn close(self) -> anyhow::Result<()> {
        drop((self.to_server, self.from_server));
        timeout(PATIENCE, self.server)
            .await
            .expect("server should stop in time")
            .expect("server should not panic")
    }
}

/// The text of a tool result that must be an error.
pub fn error_text(response: &Value) -> String {
    let result = &response["result"];
    assert_eq!(result["isError"], true, "{response}");
    result["content"][0]["text"]
        .as_str()
        .expect("text content")
        .to_owned()
}
