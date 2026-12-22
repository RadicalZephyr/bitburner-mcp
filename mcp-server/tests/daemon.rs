//! The daemon's life: sharing it, restarting it under open sessions, and
//! getting it started and stopped.

mod common;

use std::net::SocketAddr;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::time::Duration;

use bitburner_mcp::{DaemonOptions, Session};
use futures_util::SinkExt;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::{Error, Message};

use common::{Client, Daemon, FakeGame, PATIENCE, assert_works, error_text, meta, options};

#[tokio::test]
async fn two_clients_share_one_game() {
    let daemon = Daemon::start(options()).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut one = Client::spawn(daemon.addr);
    let mut two = Client::spawn(daemon.addr);

    // The same id from both, open at the same time.
    one.start_call(1).await;
    let for_one = game.receive_call().await;
    two.start_call(1).await;
    let for_two = game.receive_call().await;
    game.answer(for_two, json!("two")).await;
    game.answer(for_one, json!("one")).await;

    assert_eq!(common::result_text(&one.receive().await), "one");
    assert_eq!(common::result_text(&two.receive().await), "two");
}

#[tokio::test]
async fn closing_one_client_leaves_the_other_working() {
    let daemon = Daemon::start(options()).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut one = Client::spawn(daemon.addr);
    let mut two = Client::spawn(daemon.addr);
    assert_works(&mut one, &mut game).await;
    assert_works(&mut two, &mut game).await;

    one.close().await.expect("a clean exit");

    assert_works(&mut two, &mut game).await;
}

#[tokio::test]
async fn a_shim_starts_a_daemon_when_there_is_none() {
    let addr = free_addr().await;
    let mut client = Client::spawn_with(addr, Session::default(), move || {
        tokio::spawn(async move {
            let listener = TcpListener::bind(addr).await?;
            bitburner_mcp::daemon(listener, options()).await
        });
        Ok(())
    });

    let error = client.call_error().await;

    assert!(error.contains("isn't connected"), "{error}");
}

#[tokio::test]
async fn a_client_carries_on_after_a_restart() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);
    let mut game = FakeGame::connected(daemon.addr).await;
    assert_works(&mut client, &mut game).await;

    let daemon = daemon.restart(options()).await;

    let mut game = FakeGame::connected(daemon.addr).await;
    assert_works(&mut client, &mut game).await;
}

/// A client whose shim starts a daemon of our own version if it needs one, and
/// how often it did.
fn upgrading(addr: SocketAddr) -> (Client, Arc<AtomicUsize>) {
    let started = Arc::new(AtomicUsize::new(0));
    let count = started.clone();
    let client = Client::spawn_with(addr, Session::default(), move || {
        count.fetch_add(1, Ordering::Relaxed);
        tokio::spawn(async move {
            let listener = TcpListener::bind(addr).await?;
            bitburner_mcp::daemon(listener, options()).await
        });
        Ok(())
    });
    (client, started)
}

fn version(version: Option<&'static str>) -> DaemonOptions {
    DaemonOptions {
        version,
        ..options()
    }
}

#[tokio::test]
async fn a_newer_shim_replaces_an_older_daemon() {
    // 0.1.0-rc.1 doesn't say what it is.
    for old in [None, Some("0.1.0-rc.1"), Some("0.0.9"), Some("nonsense")] {
        let mut daemon = Daemon::start(version(old)).await;
        let (mut client, started) = upgrading(daemon.addr);

        client.call_error().await;

        assert_eq!(started.load(Ordering::Relaxed), 1, "{old:?}");
        timeout(PATIENCE, &mut daemon.task)
            .await
            .expect("the old one should be gone")
            .expect("no panic")
            .expect("no error");
    }
}

/// Two builds of one release: hashes have no order, but the number of commits
/// and the time do.
#[test]
fn a_later_build_is_newer() {
    let versions = [
        "0.1.0-rc.2",
        "0.1.0-rc.2+6.gd67520a1",
        "0.1.0-rc.2+6.gd67520a1.dirty.1766400000",
        "0.1.0-rc.2+6.gd67520a1.dirty.1766400060",
        "0.1.0-rc.2+10.g00000000",
        "0.1.0-rc.3",
    ]
    .map(|version| semver::Version::parse(version).expect("semver"));
    assert!(versions.is_sorted_by(|a, b| a < b), "{versions:?}");
}

#[tokio::test]
async fn a_shim_leaves_its_own_version_and_newer_ones_alone() {
    for other in [bitburner_mcp::VERSION, "99.0.0"] {
        let daemon = Daemon::start(version(Some(other))).await;
        let (mut client, started) = upgrading(daemon.addr);

        client.call_error().await;

        assert_eq!(started.load(Ordering::Relaxed), 0, "{other}");
        assert!(!daemon.task.is_finished(), "{other}");
    }
}

#[tokio::test]
async fn a_newer_shim_does_not_cut_off_a_slow_call() {
    let daemon = Daemon::start(version(None)).await;
    let mut game = FakeGame::connected(daemon.addr).await;
    // Not through a shim, which would replace the daemon.
    let (mut waiting, _) = connect_async(format!("ws://{}/client", daemon.addr))
        .await
        .expect("should connect");
    let watch = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": "watch", "arguments": {}, "_meta": meta()},
    });
    waiting
        .send(Message::text(watch.to_string()))
        .await
        .expect("should send");
    assert_eq!(game.receive().await["tool"], "watch");

    let (mut client, started) = upgrading(daemon.addr);

    assert_works(&mut client, &mut game).await;
    assert_eq!(started.load(Ordering::Relaxed), 0);
}

/// A shim can notice both at once, and mustn't lose the call.
#[tokio::test]
async fn a_call_right_after_a_restart_gets_through() {
    let patient = || DaemonOptions {
        game_grace: PATIENCE,
        ..options()
    };
    let mut daemon = Daemon::start(patient()).await;
    let mut client = Client::spawn(daemon.addr);
    let mut game = FakeGame::connected(daemon.addr).await;
    assert_works(&mut client, &mut game).await;

    for _ in 0..20 {
        daemon = daemon.restart(patient()).await;
        client.start_call(7).await;
        game = FakeGame::connected(daemon.addr).await;
        let id = game.receive_call().await;
        game.answer(id, json!(1)).await;
        assert_eq!(client.receive().await["id"], 7);
    }
}

#[tokio::test]
async fn a_restart_fails_the_call_in_flight() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);
    let mut game = FakeGame::connected(daemon.addr).await;
    client.start_call(1).await;
    game.receive_call().await;

    let _daemon = daemon.restart(options()).await;

    let error = error_text(&client.receive().await);
    assert!(error.contains("may or may not have finished"), "{error}");
}

#[tokio::test]
async fn listening_again_after_a_restart_says_the_tools_changed() {
    let daemon = Daemon::start(options()).await;
    let mut client = Client::spawn(daemon.addr);
    listen(&mut client, "first").await;

    let _daemon = daemon.restart(options()).await;

    let failed = client.receive().await;
    assert_eq!(failed["id"], "first");
    assert_eq!(failed["error"]["code"], -32603, "{failed}");
    listen(&mut client, "second").await;
}

/// Listen for tool changes, and expect to hear of one straight away.
async fn listen(client: &mut Client, id: &str) {
    let params = json!({"notifications": {"toolsListChanged": true}, "_meta": meta()});
    client
        .send(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "subscriptions/listen",
            "params": params,
        }))
        .await;
    for method in [
        "notifications/subscriptions/acknowledged",
        "notifications/tools/list_changed",
    ] {
        let message = client.receive().await;
        assert_eq!(message["method"], method, "{message}");
    }
}

#[tokio::test]
async fn a_client_with_a_handshake_loses_its_shim_with_the_daemon() {
    let daemon = Daemon::start(options()).await;
    let client = Client::connected(daemon.addr).await;

    let _daemon = daemon.restart(options()).await;

    client.ended().await.expect("a clean exit");
}

#[tokio::test]
async fn a_new_daemon_holds_calls_until_the_game_connects() {
    let daemon = Daemon::start(DaemonOptions {
        game_grace: PATIENCE,
        ..options()
    })
    .await;
    let mut client = Client::spawn(daemon.addr);
    client.start_call(1).await;
    // Long enough for the call to be waiting by the time the game connects.
    sleep(Duration::from_millis(100)).await;

    let mut game = FakeGame::connected(daemon.addr).await;

    let id = game.receive_call().await;
    game.answer(id, json!("here")).await;
    assert_eq!(common::result_text(&client.receive().await), "here");
}

#[tokio::test]
async fn a_new_daemon_stops_holding_calls_after_a_while() {
    let daemon = Daemon::start(DaemonOptions {
        game_grace: Duration::from_millis(200),
        ..options()
    })
    .await;
    let mut client = Client::spawn(daemon.addr);

    let error = client.call_error().await;

    assert!(error.contains("isn't connected"), "{error}");
}

#[tokio::test]
async fn the_daemon_exits_once_it_is_idle() {
    let mut daemon = Daemon::start(DaemonOptions {
        idle_exit: Duration::from_millis(300),
        ..options()
    })
    .await;
    let mut client = Client::spawn(daemon.addr);
    client.call_error().await;

    // Not while a client is connected, even one that does nothing.
    sleep(Duration::from_millis(700)).await;
    assert!(!daemon.task.is_finished());

    client.close().await.expect("a clean exit");
    timeout(PATIENCE, &mut daemon.task)
        .await
        .expect("should exit in time")
        .expect("should not panic")
        .expect("a clean exit");
}

#[tokio::test]
async fn stop_ends_the_daemon_and_frees_the_port() {
    let mut daemon = Daemon::start(options()).await;

    bitburner_mcp::stop(&daemon.addr.to_string(), false)
        .await
        .expect("should stop");

    TcpListener::bind(daemon.addr).await.expect("a free port");
    timeout(PATIENCE, &mut daemon.task)
        .await
        .expect("should exit in time")
        .expect("should not panic")
        .expect("a clean exit");
}

#[tokio::test]
async fn stopping_nothing_is_fine() {
    let addr = free_addr().await;

    bitburner_mcp::stop(&addr.to_string(), false)
        .await
        .expect("nothing to do");
}

#[tokio::test]
async fn web_pages_can_not_be_clients_or_stop_the_daemon() {
    let daemon = Daemon::start(options()).await;

    for path in ["/client", "/stop"] {
        for origin in ["file://", "https://example.com", "null"] {
            let mut request = format!("ws://{}{path}", daemon.addr)
                .into_client_request()
                .expect("a request");
            request
                .headers_mut()
                .insert("origin", origin.parse().expect("a header value"));
            match connect_async(request).await {
                Err(Error::Http(response)) => assert_eq!(response.status(), 403),
                Err(other) => panic!("{path} {origin}: {other}"),
                Ok(_) => panic!("{path} let {origin} in"),
            }
        }
    }
    assert!(!daemon.task.is_finished());
}

/// An address nobody listens on. Not one from the system, because it can hand
/// the same port to any outgoing connection before we get to use it. It gives
/// those out from 32768 up on Linux, and higher elsewhere.
async fn free_addr() -> SocketAddr {
    static NEXT: AtomicU16 = AtomicU16::new(0);
    // Spread out by process, for when several run at once.
    let base = 20_000 + (std::process::id() % 1_000) as u16 * 10;
    loop {
        let port = base + NEXT.fetch_add(1, Ordering::Relaxed);
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)).await {
            return listener.local_addr().expect("an address");
        }
    }
}

/// The real program, run the way an MCP client runs it.
struct Program {
    child: Child,
    stdin: ChildStdin,
    stdout: Lines<BufReader<ChildStdout>>,
}

impl Program {
    fn start(addr: SocketAddr, temp: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_bitburner-mcp"))
            .env("BITBURNER_MCP_BIND", addr.to_string())
            .env("TMPDIR", temp)
            .env("TEMP", temp)
            .env("TMP", temp)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .expect("should start");
        Self {
            stdin: child.stdin.take().expect("stdin"),
            stdout: BufReader::new(child.stdout.take().expect("stdout")).lines(),
            child,
        }
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        let request = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        self.stdin
            .write_all(format!("{request}\n").as_bytes())
            .await
            .expect("should be reading");
        let line = timeout(PATIENCE, self.stdout.next_line())
            .await
            .expect("should answer in time")
            .expect("should be readable")
            .expect("should not hang up");
        serde_json::from_str(&line).expect("JSON")
    }

    async fn list_tools(&mut self) {
        let response = self.request("tools/list", json!({"_meta": meta()})).await;
        assert!(response["result"]["tools"].is_array(), "{response}");
    }

    async fn exited(mut self) {
        let status = timeout(PATIENCE, self.child.wait())
            .await
            .expect("should exit in time")
            .expect("should have a status");
        assert!(status.success(), "{status}");
    }
}

#[tokio::test]
async fn shims_started_together_leave_one_daemon_that_outlives_them() {
    let addr = free_addr().await;
    let temp = Path::new(env!("CARGO_TARGET_TMPDIR")).join("together");
    std::fs::create_dir_all(&temp).expect("a directory");
    // Only the daemon that got the port writes a log, starting a fresh one.
    let started = || {
        let log = std::fs::read_to_string(temp.join("bitburner-mcp.log")).expect("a log");
        let line = log.lines().next().expect("a first line").to_owned();
        assert!(line.contains("daemon started"), "{line}");
        line
    };

    let mut one = Program::start(addr, &temp);
    let mut two = Program::start(addr, &temp);
    tokio::join!(one.list_tools(), two.list_tools());
    let first = started();

    for mut program in [one, two] {
        program.stdin.shutdown().await.expect("should close");
        drop(program.stdin);
        let status = timeout(PATIENCE, program.child.wait())
            .await
            .expect("should exit in time")
            .expect("should have a status");
        assert!(status.success(), "{status}");
    }
    TcpStream::connect(addr)
        .await
        .expect("the daemon is still up");
    Program::start(addr, &temp).list_tools().await;
    assert_eq!(started(), first);

    bitburner_mcp::stop(&addr.to_string(), false)
        .await
        .expect("should stop");
}

#[tokio::test]
async fn the_program_exits_by_itself_after_losing_a_handshake() {
    let addr = free_addr().await;
    let temp = Path::new(env!("CARGO_TARGET_TMPDIR")).join("handshake");
    std::fs::create_dir_all(&temp).expect("a directory");
    let mut program = Program::start(addr, &temp);
    let client = json!({"name": "test", "version": "0"});
    program
        .request(
            "initialize",
            json!({"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": client}),
        )
        .await;

    bitburner_mcp::stop(&addr.to_string(), false)
        .await
        .expect("should stop");

    // Its stdin is still open, so it can't be waiting for that.
    program.exited().await;
}

#[tokio::test]
async fn help_is_the_file_that_comes_with_it() {
    for args in [&["--help"][..], &["-h"], &["--tier", "writer", "--help"]] {
        let output = Command::new(env!("CARGO_BIN_EXE_bitburner-mcp"))
            .args(args)
            .stdin(Stdio::null())
            .output()
            .await
            .expect("should run");

        assert!(output.status.success(), "{args:?}");
        let help = String::from_utf8(output.stdout).expect("text");
        assert_eq!(help, include_str!("../../OPTIONS.md"), "{args:?}");
    }
}

#[tokio::test]
async fn an_unknown_tier_is_refused() {
    let output = Command::new(env!("CARGO_BIN_EXE_bitburner-mcp"))
        .args(["--tier", "wizard"])
        .stdin(Stdio::null())
        .output()
        .await
        .expect("should run");
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success());
    assert!(error.contains("unknown tier wizard"), "{error}");

    let daemon = Daemon::start(options()).await;
    match connect_async(format!("ws://{}/client?tier=wizard", daemon.addr)).await {
        Err(Error::Http(response)) => assert_eq!(response.status(), 400),
        other => panic!("{:?}", other.map(|_| "let in")),
    }
}

/// A `watch` that's running, and its call id in the game.
async fn watching(daemon: &Daemon) -> (FakeGame, Client, u64) {
    let mut game = FakeGame::connected(daemon.addr).await;
    let mut client = Client::spawn(daemon.addr);
    client
        .send(json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": "watch", "arguments": {}, "_meta": meta()},
        }))
        .await;
    let call = game.receive().await;
    assert_eq!(call["tool"], "watch");
    let id = call["id"].as_u64().expect("an id");
    (game, client, id)
}

#[tokio::test]
async fn stopping_waits_for_slow_calls_unless_forced() {
    let mut daemon = Daemon::start(options()).await;
    let addr = daemon.addr.to_string();
    let (_game, mut client, _) = watching(&daemon).await;

    let refused = bitburner_mcp::stop(&addr, false).await;
    let refused = refused.expect_err("should refuse").to_string();
    assert!(refused.contains("--force"), "{refused}");
    // Nothing else is worth waiting for, and nothing broke.
    assert!(!daemon.task.is_finished());

    bitburner_mcp::stop(&addr, true).await.expect("should stop");
    (&mut daemon.task).await.unwrap().expect("a clean end");
    assert_eq!(client.receive().await["id"], 7);
}

#[tokio::test]
async fn a_slow_call_that_was_answered_does_not_hold_up_a_restart() {
    let daemon = Daemon::start(options()).await;
    let (mut game, mut client, id) = watching(&daemon).await;
    game.answer(id, json!("done")).await;
    client.receive().await;

    bitburner_mcp::stop(&daemon.addr.to_string(), false)
        .await
        .expect("should stop");
}

#[tokio::test]
async fn cancelling_a_slow_call_tells_the_game() {
    let daemon = Daemon::start(options()).await;
    let (mut game, mut client, id) = watching(&daemon).await;

    client
        .send(json!({
            "jsonrpc": "2.0",
            "method": "notifications/cancelled",
            "params": {"requestId": 7, "_meta": meta()},
        }))
        .await;

    assert_eq!(game.receive().await, json!({"type": "cancel", "id": id}));
    bitburner_mcp::stop(&daemon.addr.to_string(), false)
        .await
        .expect("should stop");
}

#[tokio::test]
async fn a_client_that_leaves_cancels_its_slow_call() {
    let daemon = Daemon::start(options()).await;
    let (mut game, client, id) = watching(&daemon).await;

    client.close().await.expect("a clean end");

    assert_eq!(game.receive().await, json!({"type": "cancel", "id": id}));
}
