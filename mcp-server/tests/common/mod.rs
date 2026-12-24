//! An MCP client that speaks JSON lines to a shim, a daemon behind it, and a
//! websocket playing the game.

// Each test file uses a different part of this.
#![allow(dead_code)]

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use bitburner_mcp::{DaemonOptions, GameScript, Session, Tier};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::io::{
    AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf, duplex,
    split,
};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

/// The script these daemons want the game to run.
pub const SCRIPT: &str = "// bitburner-mcp 9.9.9+test\nexport function main() {}\n";
pub const VERSION: &str = "9.9.9+test";
pub const STEAM: &str = "file://";

/// Long enough for a slow machine, short enough that a hang fails the test.
pub const PATIENCE: Duration = Duration::from_secs(5);

/// No waiting for the game, and no exiting under a slow test.
pub fn options() -> DaemonOptions {
    DaemonOptions {
        version: Some(bitburner_mcp::VERSION),
        script: GameScript::new(SCRIPT).expect("a version"),
        folder: new_folder(),
        call_timeout: PATIENCE,
        game_grace: Duration::ZERO,
        silence: Duration::from_secs(15),
        long_silence: Duration::from_secs(15),
        idle_exit: Duration::from_secs(60),
    }
}

/// A folder that no other test uses. It doesn't exist yet.
pub fn new_folder() -> PathBuf {
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    let count = COUNT.fetch_add(1, Ordering::Relaxed);
    let folder = scratch(&format!("daemon-{count}"));
    // From an earlier process that had the same id.
    let _ = std::fs::remove_dir_all(&folder);
    folder
}

/// A daemon that goes away when it's dropped, like one that crashed.
pub struct Daemon {
    pub addr: SocketAddr,
    pub task: JoinHandle<anyhow::Result<()>>,
}

impl Daemon {
    pub async fn start(options: DaemonOptions) -> Self {
        Self::start_at(free_addr().await, options).await
    }

    pub async fn start_at(addr: SocketAddr, options: DaemonOptions) -> Self {
        let listener = TcpListener::bind(addr).await.expect("a free port");
        let addr = listener.local_addr().expect("an address");
        let task = tokio::spawn(bitburner_mcp::daemon(listener, options));
        Self { addr, task }
    }

    /// Kill the daemon and start another on the same port.
    pub async fn restart(self, options: DaemonOptions) -> Self {
        let addr = self.addr;
        self.kill().await;
        Self::start_at(addr, options).await
    }

    pub async fn kill(mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub struct Client {
    to_server: WriteHalf<DuplexStream>,
    from_server: Lines<BufReader<ReadHalf<DuplexStream>>>,
    shim: JoinHandle<anyhow::Result<()>>,
}

impl Client {
    /// A client whose shim expects a daemon at `addr`, now or soon.
    pub fn spawn(addr: SocketAddr) -> Self {
        Self::spawn_as(addr, Tier::Analyst)
    }

    pub fn spawn_as(addr: SocketAddr, tier: Tier) -> Self {
        let session = Session {
            tier,
            ..Session::default()
        };
        Self::spawn_with(addr, session, || Ok(()))
    }

    pub fn spawn_with(
        addr: SocketAddr,
        session: Session,
        start_daemon: impl Fn() -> anyhow::Result<()> + Send + Sync + 'static,
    ) -> Self {
        let (ours, theirs) = duplex(64 * 1024);
        let (reader, writer) = split(theirs);
        let shim = tokio::spawn(async move {
            bitburner_mcp::shim(reader, writer, &addr.to_string(), session, start_daemon).await
        });
        let (from_server, to_server) = split(ours);
        Self {
            to_server,
            from_server: BufReader::new(from_server).lines(),
            shim,
        }
    }

    /// A client that has finished the `2025-11-25` handshake.
    pub async fn connected(addr: SocketAddr) -> Self {
        let mut client = Self::spawn(addr);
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
            "params": {"name": "player", "arguments": {}, "_meta": meta()},
        }))
        .await;
    }

    /// Call a tool and return the response.
    pub async fn call(&mut self, tool: &str, args: Value) -> Value {
        let params = json!({"name": tool, "arguments": args, "_meta": meta()});
        self.request("tools/call", params).await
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

    /// Hang up, and return what the shim returned.
    pub async fn close(self) -> anyhow::Result<()> {
        drop((self.to_server, self.from_server));
        ended(self.shim).await
    }

    /// Wait for the shim to end by itself, and return what it returned.
    pub async fn ended(self) -> anyhow::Result<()> {
        ended(self.shim).await
    }
}

async fn ended(shim: JoinHandle<anyhow::Result<()>>) -> anyhow::Result<()> {
    timeout(PATIENCE, shim)
        .await
        .expect("shim should end in time")
        .expect("shim should not panic")
}

/// What a client without a handshake sends with every request.
pub fn meta() -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": {"name": "test", "version": "0"},
        "io.modelcontextprotocol/clientCapabilities": {},
    })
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

pub struct FakeGame(WebSocketStream<MaybeTlsStream<TcpStream>>);

impl FakeGame {
    pub async fn dial(addr: SocketAddr, origin: &str) -> Result<Self, Error> {
        let mut request = format!("ws://{addr}").into_client_request()?;
        request
            .headers_mut()
            .insert("origin", origin.parse().expect("a header value"));
        Ok(Self(connect_async(request).await?.0))
    }

    /// Connect and say hello, without reading the answer.
    pub async fn hello(addr: SocketAddr, version: &str) -> Self {
        let mut game = Self::dial(addr, STEAM).await.expect("should connect");
        game.send(json!({"type": "hello", "version": version}))
            .await;
        game
    }

    pub async fn connected(addr: SocketAddr) -> Self {
        let mut game = Self::hello(addr, VERSION).await;
        assert_eq!(game.receive().await, json!({"type": "welcome"}));
        game
    }

    pub async fn send(&mut self, frame: Value) {
        self.0
            .send(Message::text(frame.to_string()))
            .await
            .expect("server should be reading");
    }

    /// The next frame. It says that it's alive when it's asked, but only while a
    /// test is waiting here.
    pub async fn receive(&mut self) -> Value {
        loop {
            let frame = self.receive_any().await;
            if frame != json!({"type": "ping"}) {
                return frame;
            }
            self.send(json!({"type": "pong"})).await;
        }
    }

    pub async fn receive_any(&mut self) -> Value {
        let message = timeout(PATIENCE, self.0.next())
            .await
            .expect("server should send in time")
            .expect("server should not hang up")
            .expect("websocket should work");
        serde_json::from_str(message.to_text().expect("a text frame")).expect("JSON")
    }

    /// The next call, after answering the one that reads the script it's about.
    pub async fn receive_after_reading(&mut self, code: &str) -> Value {
        let read = self.receive().await;
        assert_eq!(read["tool"], "read_file", "{read}");
        self.answer(read["id"].as_u64().expect("an id"), json!(code))
            .await;
        self.receive().await
    }

    /// Wait for a call to `player` and return its id.
    pub async fn receive_call(&mut self) -> u64 {
        let frame = self.receive().await;
        let id = frame["id"].as_u64().expect("a numeric id");
        assert_eq!(
            frame,
            json!({"type": "call", "id": id, "tool": "player", "args": {}})
        );
        id
    }

    pub async fn answer(&mut self, id: u64, value: Value) {
        self.send(json!({"type": "result", "id": id, "value": value}))
            .await;
    }

    /// Wait for the server to close the connection.
    pub async fn hung_up(&mut self) {
        let end = timeout(PATIENCE, self.0.next())
            .await
            .expect("server should close in time");
        assert!(matches!(end, None | Some(Ok(Message::Close(_)))), "{end:?}");
    }
}

/// One call, all the way through.
pub async fn assert_works(client: &mut Client, game: &mut FakeGame) {
    client.start_call(7).await;
    let id = game.receive_call().await;
    game.answer(id, json!({"money": 1000})).await;
    let response = client.receive().await;
    assert_eq!(response["id"], 7);
    assert_ne!(response["result"]["isError"], true, "{response}");
    assert_eq!(result_value(&response), json!({"money": 1000}));
}

pub fn result_text(response: &Value) -> &str {
    response["result"]["content"][0]["text"]
        .as_str()
        .expect("text content")
}

/// A tool result that isn't text.
pub fn result_value(response: &Value) -> Value {
    serde_json::from_str(result_text(response)).expect("the game's value as JSON")
}

/// A path for a test's files. Test programs can run at the same time, so each
/// process has its own.
pub fn scratch(name: &str) -> PathBuf {
    Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}-{}", std::process::id()))
}

/// An address that no other test gets, and nobody listens on. The system hands
/// out free ports from a range above these, and gives one that a test let go of
/// to the next one that asks, but some tests use theirs again. This doesn't
/// listen on it to find out, because it might not be free right afterwards.
pub async fn free_addr() -> SocketAddr {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    loop {
        let next = NEXT.fetch_add(1, Ordering::Relaxed);
        let port = 20_000 + (std::process::id() as usize * 100 + next) % 12_000;
        let addr = SocketAddr::from(([127, 0, 0, 1], port as u16));
        if TcpStream::connect(addr).await.is_err() {
            return addr;
        }
    }
}

/// A fresh scripts folder. The name needs escaping on its way to the daemon.
pub fn folder(name: &str) -> PathBuf {
    let root = scratch(name);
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
