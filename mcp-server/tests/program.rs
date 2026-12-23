//! The real program, run the way an MCP client runs it.
//!
//! Tests that start programs belong here, and those that use a port again don't.
//! A program that starts holds copies of our open ports for a moment, and cargo
//! runs each file as a process of its own.

mod common;

use std::net::SocketAddr;
use std::path::Path;
use std::process::Stdio;

use bitburner_mcp::Cut;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::TcpStream;
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::timeout;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Error;

use common::{Daemon, PATIENCE, free_addr, meta, options, scratch};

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
    let temp = scratch("together");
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

    bitburner_mcp::stop(&addr.to_string(), Cut::Nothing)
        .await
        .expect("should stop");
}

#[tokio::test]
async fn the_program_exits_by_itself_after_losing_a_handshake() {
    let addr = free_addr().await;
    let temp = scratch("handshake");
    std::fs::create_dir_all(&temp).expect("a directory");
    let mut program = Program::start(addr, &temp);
    let client = json!({"name": "test", "version": "0"});
    program
        .request(
            "initialize",
            json!({"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": client}),
        )
        .await;

    bitburner_mcp::stop(&addr.to_string(), Cut::Nothing)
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
