//! Getting the script into a game for the first time.

mod common;

use std::net::SocketAddr;
use std::time::Duration;

use bitburner_mcp::DEFAULT_PORT;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::sleep;

use common::{Client, Daemon, FakeGame, SCRIPT, assert_works, options};

const WEB: &str = "https://bitburner-official.github.io";

/// Send a request in pieces, and return the head and body of the response.
async fn request(addr: SocketAddr, pieces: &[&str]) -> (String, String) {
    let mut stream = TcpStream::connect(addr).await.expect("a daemon");
    for piece in pieces {
        stream.write_all(piece.as_bytes()).await.expect("writing");
        sleep(Duration::from_millis(20)).await;
    }
    let mut response = String::new();
    stream.read_to_string(&mut response).await.expect("text");
    let (head, body) = response.split_once("\r\n\r\n").expect("a response");
    (head.to_owned(), body.to_owned())
}

async fn get(addr: SocketAddr, origin: Option<&str>) -> (String, String) {
    let origin = origin.map_or(String::new(), |origin| format!("origin: {origin}\r\n"));
    let request_text = format!("GET /mcp.js HTTP/1.1\r\nHost: localhost\r\n{origin}\r\n");
    request(addr, &[&request_text]).await
}

#[tokio::test]
async fn the_game_can_download_the_script() {
    let daemon = Daemon::start(options()).await;

    // The Steam build doesn't send an origin.
    let (head, body) = get(daemon.addr, None).await;
    assert!(head.starts_with("HTTP/1.1 200 OK"), "{head}");
    assert_eq!(body, SCRIPT);

    let (head, body) = get(daemon.addr, Some(WEB)).await;
    assert!(
        head.contains(&format!("Access-Control-Allow-Origin: {WEB}")),
        "{head}"
    );
    assert_eq!(body, SCRIPT);
}

#[tokio::test]
async fn other_pages_can_not() {
    let daemon = Daemon::start(options()).await;

    for origin in ["https://example.com", "null", &format!("{WEB}.evil.com")] {
        let (head, body) = get(daemon.addr, Some(origin)).await;
        assert!(head.starts_with("HTTP/1.1 403"), "{origin}: {head}");
        assert!(!head.contains("Access-Control"), "{head}");
        assert_eq!(body, "");
    }
}

#[tokio::test]
async fn a_request_can_come_in_pieces() {
    let daemon = Daemon::start(options()).await;

    let pieces = ["GE", "T /mcp", ".js HTTP/1.1\r\nHo", "st: x\r\n\r\n"];
    let (_, body) = request(daemon.addr, &pieces).await;

    assert_eq!(body, SCRIPT);
}

#[tokio::test]
async fn downloads_do_not_get_in_the_way_of_the_rest() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);
    let mut game = FakeGame::connected(daemon.addr).await;
    assert_works(&mut client, &mut game).await;

    get(daemon.addr, None).await;
    // One that never says what it wants.
    let _silent = TcpStream::connect(daemon.addr).await.expect("a daemon");

    assert_works(&mut client, &mut game).await;
}

#[tokio::test]
async fn the_error_has_the_commands_for_this_port() {
    let daemon = Daemon::start(options()).await;
    let port = daemon.addr.port();
    assert_ne!(port, DEFAULT_PORT);

    let error = Client::spawn(daemon.addr).call_error().await;

    let commands = format!(
        "```\nwget http://localhost:{port}/mcp.js mcp/mcp.js\n\
         run mcp/mcp.js ws://localhost:{port}\n```"
    );
    assert!(error.contains(&commands), "{error}");
}
