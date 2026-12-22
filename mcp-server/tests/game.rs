//! The game protocol, tested with a real websocket playing the game and a
//! JSON-lines MCP client on the other side.

mod common;

use std::net::SocketAddr;
use std::time::Duration;

use bitburner_mcp::Game;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

use common::{Client, PATIENCE, error_text};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const STEAM: &str = "file://";

struct FakeGame(WebSocketStream<MaybeTlsStream<TcpStream>>);

impl FakeGame {
    async fn dial(addr: SocketAddr, origin: &str) -> Result<Self, Error> {
        let mut request = format!("ws://{addr}").into_client_request()?;
        request
            .headers_mut()
            .insert("origin", origin.parse().expect("a header value"));
        Ok(Self(connect_async(request).await?.0))
    }

    /// Connect and say hello, without reading the answer.
    async fn hello(addr: SocketAddr, version: &str) -> Self {
        let mut game = Self::dial(addr, STEAM).await.expect("should connect");
        game.send(json!({"type": "hello", "version": version}))
            .await;
        game
    }

    async fn connected(addr: SocketAddr) -> Self {
        let mut game = Self::hello(addr, VERSION).await;
        assert_eq!(game.receive().await, json!({"type": "welcome"}));
        game
    }

    async fn send(&mut self, frame: Value) {
        self.0
            .send(Message::text(frame.to_string()))
            .await
            .expect("server should be reading");
    }

    async fn receive(&mut self) -> Value {
        let message = timeout(PATIENCE, self.0.next())
            .await
            .expect("server should send in time")
            .expect("server should not hang up")
            .expect("websocket should work");
        serde_json::from_str(message.to_text().expect("a text frame")).expect("JSON")
    }

    /// Wait for a call to `player` and return its id.
    async fn receive_call(&mut self) -> u64 {
        let frame = self.receive().await;
        let id = frame["id"].as_u64().expect("a numeric id");
        assert_eq!(
            frame,
            json!({"type": "call", "id": id, "tool": "player", "args": {}})
        );
        id
    }

    async fn answer(&mut self, id: u64, value: Value) {
        self.send(json!({"type": "result", "id": id, "value": value}))
            .await;
    }

    /// Wait for the server to close the connection.
    async fn hung_up(&mut self) {
        let end = timeout(PATIENCE, self.0.next())
            .await
            .expect("server should close in time");
        assert!(matches!(end, None | Some(Ok(Message::Close(_)))), "{end:?}");
    }
}

async fn start_with(call_timeout: Duration) -> (SocketAddr, Client) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let addr = listener.local_addr().expect("an address");
    let game = Game::new(call_timeout);
    tokio::spawn(bitburner_mcp::accept(listener, game.clone()));
    (addr, Client::connected(game).await)
}

async fn start() -> (SocketAddr, Client) {
    start_with(PATIENCE).await
}

/// One call, all the way through.
async fn assert_works(client: &mut Client, game: &mut FakeGame) {
    client.start_call(7).await;
    let id = game.receive_call().await;
    game.answer(id, json!({"money": 1000})).await;
    let response = client.receive().await;
    assert_eq!(response["id"], 7);
    assert_ne!(response["result"]["isError"], true, "{response}");
    assert_eq!(result_value(&response), json!({"money": 1000}));
}

fn result_value(response: &Value) -> Value {
    let text = response["result"]["content"][0]["text"]
        .as_str()
        .expect("text content");
    serde_json::from_str(text).expect("the game's value as JSON")
}

#[tokio::test]
async fn a_call_reaches_the_game_and_its_result_comes_back() {
    let (addr, mut client) = start().await;
    let mut game = FakeGame::connected(addr).await;

    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn answers_in_another_order_reach_the_right_calls() {
    let (addr, mut client) = start().await;
    let mut game = FakeGame::connected(addr).await;
    client.start_call(10).await;
    let first = game.receive_call().await;
    client.start_call(11).await;
    let second = game.receive_call().await;

    game.answer(second, json!("second")).await;
    let response = client.receive().await;
    assert_eq!(response["id"], 11);
    assert_eq!(result_value(&response), "second");

    game.answer(first, json!("first")).await;
    let response = client.receive().await;
    assert_eq!(response["id"], 10);
    assert_eq!(result_value(&response), "first");
}

#[tokio::test]
async fn an_error_from_the_game_is_a_tool_error() {
    let (addr, mut client) = start().await;
    let mut game = FakeGame::connected(addr).await;
    client.start_call(1).await;
    let id = game.receive_call().await;

    game.send(json!({"type": "error", "id": id, "code": "failed", "message": "out of RAM"}))
        .await;

    assert_eq!(error_text(&client.receive().await), "out of RAM");
}

#[tokio::test]
async fn a_game_of_another_version_is_told_to_update() {
    let (addr, mut client) = start().await;

    let mut game = FakeGame::hello(addr, "0.0.0-old").await;

    assert_eq!(
        game.receive().await,
        json!({"type": "outdated", "version": VERSION})
    );
    game.hung_up().await;
    let error = client.call_error().await;
    assert!(error.contains("different version"), "{error}");
}

#[tokio::test]
async fn a_second_game_replaces_the_first() {
    let (addr, mut client) = start().await;
    let mut first = FakeGame::connected(addr).await;

    let mut second = FakeGame::connected(addr).await;

    assert_eq!(first.receive().await, json!({"type": "replaced"}));
    first.hung_up().await;
    assert_works(&mut client, &mut second).await;
}

#[tokio::test]
async fn an_outdated_game_does_not_push_out_a_working_one() {
    let (addr, mut client) = start().await;
    let mut working = FakeGame::connected(addr).await;

    let mut old = FakeGame::hello(addr, "0.0.0-old").await;

    assert_eq!(old.receive().await["type"], "outdated");
    assert_works(&mut client, &mut working).await;
}

#[tokio::test]
async fn a_disconnect_fails_the_call_in_flight() {
    let (addr, mut client) = start().await;
    let mut game = FakeGame::connected(addr).await;
    client.start_call(1).await;
    game.receive_call().await;

    drop(game);

    let error = error_text(&client.receive().await);
    assert!(error.contains("may or may not have finished"), "{error}");
}

#[tokio::test]
async fn a_reconnected_game_works_in_the_same_session() {
    let (addr, mut client) = start().await;
    drop(FakeGame::connected(addr).await);

    let mut game = FakeGame::connected(addr).await;

    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn a_call_that_takes_too_long_says_the_game_is_busy() {
    let (addr, mut client) = start_with(Duration::from_millis(200)).await;
    let mut game = FakeGame::connected(addr).await;
    client.start_call(1).await;
    let late = game.receive_call().await;

    let error = error_text(&client.receive().await);
    assert!(error.contains("still busy"), "{error}");

    // The late answer goes nowhere, and the next call gets its own.
    game.answer(late, json!("late")).await;
    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn a_taken_port_is_reported_and_retried() {
    let other = std::net::TcpListener::bind("127.0.0.1:0").expect("a free port");
    let addr = other.local_addr().expect("an address");
    let game = Game::new(PATIENCE);
    let mut client = Client::connected(game.clone()).await;
    tokio::spawn(async move { bitburner_mcp::listen(&addr.to_string(), game).await });

    timeout(PATIENCE, async {
        while !client.call_error().await.contains("using the port") {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("calls should say the port is taken");

    drop(other);
    timeout(PATIENCE, async {
        while FakeGame::dial(addr, STEAM).await.is_err() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the server should get the port");
    let mut game = FakeGame::connected(addr).await;
    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn only_the_games_own_pages_may_connect() {
    let (addr, _client) = start().await;

    for origin in [STEAM, "https://bitburner-official.github.io"] {
        assert!(FakeGame::dial(addr, origin).await.is_ok(), "{origin}");
    }
    for origin in ["https://example.com", "null"] {
        match FakeGame::dial(addr, origin).await {
            Err(Error::Http(response)) => assert_eq!(response.status(), 403, "{origin}"),
            Err(other) => panic!("{origin}: {other}"),
            Ok(_) => panic!("{origin} got in"),
        }
    }
}

#[test]
fn both_halves_have_the_same_version() {
    let package: Value =
        serde_json::from_str(include_str!("../../ingame/package.json")).expect("JSON");

    assert_eq!(package["version"], VERSION);
}
