//! The command line. Without a command it's the shim an MCP client starts, so
//! stdout carries only JSON-RPC.

use std::fs::File;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use bitburner_mcp::{Cut, DEFAULT_PORT, DaemonOptions, GameScript, Session, Tier};
use tokio::net::TcpListener;

/// What `--help` prints. It comes with every download too.
const HELP: &str = include_str!("../../OPTIONS.md");

/// How long `restart` waits for calls that can change something. `run_code` can
/// take 25 seconds.
const CHANGE_TIME: Duration = Duration::from_secs(35);

#[tokio::main]
async fn main() {
    let code = match run().await {
        Ok(()) => 0,
        Err(err) => {
            eprintln!("bitburner-mcp: {err:#}");
            1
        }
    };
    // Not a plain return: that waits for the read of stdin to finish, and the
    // shim can be done before the client closes it.
    std::process::exit(code);
}

async fn run() -> Result<()> {
    let bind =
        std::env::var("BITBURNER_MCP_BIND").unwrap_or_else(|_| format!("127.0.0.1:{DEFAULT_PORT}"));
    // Looked up now because Linux loses track of it once a build replaces the
    // file, and the shim has to start the new build.
    let exe = std::env::current_exe().context("finding our own path")?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        _ if args.iter().any(|arg| arg == "--help" || arg == "-h") => {
            print!("{HELP}");
            Ok(())
        }
        Some("--version") => {
            println!("{}", bitburner_mcp::VERSION);
            Ok(())
        }
        Some("daemon") => daemon(&bind).await,
        Some("restart") => {
            let force = match &args[1..] {
                [] => false,
                [option] if option == "--force" => true,
                _ => bail!("restart only takes --force"),
            };
            if force {
                bitburner_mcp::stop(&bind, Cut::Everything).await?;
            } else {
                bitburner_mcp::stop_between_changes(&bind, CHANGE_TIME).await?;
            }
            start_daemon(&exe)?;
            println!("restarted; the log is {}", log_path().display());
            Ok(())
        }
        _ => {
            let session = session(&args)?;
            let (stdin, stdout) = (tokio::io::stdin(), tokio::io::stdout());
            bitburner_mcp::shim(stdin, stdout, &bind, session, || start_daemon(&exe)).await
        }
    }
}

/// What the shim's options allow.
fn session(args: &[String]) -> Result<Session> {
    let mut session = Session::default();
    let mut args = args.iter().map(String::as_str);
    while let Some(arg) = args.next() {
        match arg {
            "--tier" => session.tier = args.next().context("--tier needs a tier")?.parse()?,
            "--may-ask" => {
                let tier = args.next().context("--may-ask needs a tier")?;
                session.may_ask = Some(tier.parse()?);
            }
            "--late-game" => session.late_game = true,
            "--scripts" => {
                let folder = args.next().context("--scripts needs a folder")?;
                session.scripts = Some(scripts_folder(folder)?);
            }
            "--sync" => session.sync = true,
            // Whatever isn't clear means that we ask. Apps can pass on a switch
            // that they didn't fill in.
            "--ask-before-install" => {
                let ask = args
                    .next()
                    .context("--ask-before-install needs true or false")?;
                session.install_unasked = ask == "false";
            }
            _ => bail!("unknown option {arg}; --help lists them"),
        }
    }
    // Neither an analyst nor someone without a folder has anything to sync, and
    // leaving it at that would look like it works.
    ensure!(
        !session.sync || (session.scripts.is_some() && session.tier >= Tier::Writer),
        "--sync needs --scripts, and --tier writer or player"
    );
    ensure!(
        session.may_ask.is_none_or(|tier| tier > session.tier),
        "--may-ask needs a tier above the one from --tier"
    );
    Ok(session)
}

/// The folder's full path, because the daemon isn't where we are.
fn scripts_folder(folder: &str) -> Result<PathBuf> {
    let path = std::fs::canonicalize(folder)
        .with_context(|| format!("finding the scripts folder {folder}"))?;
    ensure!(path.is_dir(), "{folder} isn't a folder");
    Ok(path)
}

async fn daemon(bind: &str) -> Result<()> {
    // Holding the port is what makes us the daemon. If another has it, leave
    // before touching its log.
    let listener = TcpListener::bind(bind)
        .await
        .with_context(|| format!("binding {bind}"))?;
    let log = File::create(log_path()).context("creating the log")?;
    tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(Mutex::new(log))
        .init();
    std::panic::set_hook(Box::new(|panic| tracing::error!("{panic}")));
    tracing::info!(pid = std::process::id(), %bind, version = bitburner_mcp::VERSION, "daemon started");
    let options = DaemonOptions {
        version: Some(bitburner_mcp::VERSION),
        script: GameScript::built_in()?,
        folder: bitburner_mcp::default_folder().context("finding a folder for our data")?,
        call_timeout: Duration::from_secs(30),
        // `mcp.js` tries to reconnect every 5 seconds.
        game_grace: Duration::from_secs(6),
        silence: Duration::from_secs(15),
        // A game with thousands of scripts has frozen for over a minute, and
        // come back.
        long_silence: Duration::from_secs(120),
        idle_exit: Duration::from_secs(60),
    };
    bitburner_mcp::daemon(listener, options).await
}

fn log_path() -> PathBuf {
    std::env::temp_dir().join("bitburner-mcp.log")
}

/// A copy of the program at `exe` in `folder`, named for what's in it. Clears
/// away older ones, as far as nobody is running them.
fn own_copy(exe: &Path, folder: &Path) -> Result<PathBuf> {
    let program = std::fs::read(exe)?;
    let mut hasher = DefaultHasher::new();
    program.hash(&mut hasher);
    let name = format!("bitburner-mcp-{:016x}.exe", hasher.finish());
    let copy = folder.join(&name);
    std::fs::create_dir_all(folder)?;
    if !copy.exists() {
        // Under another name first, so that nobody starts half a program.
        let unfinished = folder.join(format!("{name}.{}", std::process::id()));
        std::fs::write(&unfinished, program)?;
        std::fs::set_permissions(&unfinished, std::fs::metadata(exe)?.permissions())?;
        let renamed = std::fs::rename(&unfinished, &copy);
        // Another shim can have been first, and be running it already.
        if renamed.is_err() {
            let _ = std::fs::remove_file(&unfinished);
        }
        ensure!(copy.exists(), "copying the program didn't work");
    }
    for entry in std::fs::read_dir(folder)?.flatten() {
        let other = entry.file_name();
        if other != *name && Path::new(&other).extension().is_some_and(|it| it == "exe") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(copy)
}

/// Start a daemon that outlives us. If there already is one, the new one finds
/// the port taken and exits.
fn start_daemon(exe: &Path) -> Result<()> {
    // Windows can't replace a program that's running, and this one goes on for a
    // while after the app that started us has gone. Claude Desktop then can't
    // update the extension.
    let copy = if cfg!(windows) {
        // Running from where we are is still better than not at all.
        bitburner_mcp::default_folder()
            .and_then(|folder| own_copy(exe, &folder.join("daemon")).ok())
    } else {
        None
    };
    let exe = copy.as_deref().unwrap_or(exe);
    let mut command = Command::new(exe);
    command
        .arg("daemon")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Out of our process group, so that whatever stops the shim leaves the
    // daemon alone.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    {
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        std::os::windows::process::CommandExt::creation_flags(
            &mut command,
            DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
        );
    }
    let mut child = command
        .spawn()
        .with_context(|| format!("running {}", exe.display()))?;
    // Reap it if it ends before we do.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Session> {
        let args: Vec<String> = args.iter().map(|&arg| arg.to_owned()).collect();
        session(&args)
    }

    #[test]
    fn the_help_has_exactly_the_options_there_are() {
        let mut documented: Vec<_> = HELP
            .lines()
            .filter_map(|line| line.strip_prefix("### "))
            .map(|heading| heading.split(' ').next().unwrap())
            .filter(|option| !["--help", "--version"].contains(option))
            .collect();
        // The arms of the match in `session`.
        let mut parsed: Vec<_> = include_str!("main.rs")
            .lines()
            .filter_map(|line| line.trim().strip_prefix('"')?.split_once("\" => "))
            .map(|(option, _)| option)
            .filter(|option| option.starts_with("--"))
            .collect();
        documented.sort_unstable();
        parsed.sort_unstable();

        assert_eq!(documented, parsed);
        assert!(!parsed.is_empty());
    }

    #[test]
    fn the_copy_is_the_program_and_replaces_older_ones() {
        let root = std::env::temp_dir().join(format!("bitburner-mcp-copy-{}", std::process::id()));
        let folder = root.join("daemon");
        std::fs::create_dir_all(&root).unwrap();
        let exe = root.join("program");

        std::fs::write(&exe, "one").unwrap();
        let first = own_copy(&exe, &folder).unwrap();
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "one");
        assert_eq!(own_copy(&exe, &folder).unwrap(), first);

        std::fs::write(&exe, "two").unwrap();
        let second = own_copy(&exe, &folder).unwrap();
        assert_eq!(std::fs::read_to_string(&second).unwrap(), "two");
        let left: Vec<_> = std::fs::read_dir(&folder).unwrap().flatten().collect();
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(left[0].path(), second);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn options_do_what_the_help_says() {
        for tier in ["analyst", "writer", "player"] {
            assert!(HELP.contains(&format!("- `{tier}` ")), "{tier}");
            assert_eq!(parse(&["--tier", tier]).unwrap().tier.to_string(), tier);
        }
        assert_eq!(parse(&[]).unwrap().tier, Tier::Analyst);

        let asks = parse(&["--may-ask", "writer"]).unwrap();
        assert_eq!(asks.may_ask, Some(Tier::Writer));
        assert!(parse(&["--tier", "player", "--may-ask", "writer"]).is_err());

        assert!(parse(&["--tier", "writer", "--scripts", ".", "--sync"]).is_ok());
        assert!(parse(&["--tier", "writer", "--sync"]).is_err());
        assert!(parse(&["--may-ask", "writer", "--scripts", ".", "--sync"]).is_err());

        assert!(!parse(&[]).unwrap().install_unasked);
        for (value, unasked) in [("true", false), ("false", true), ("${x}", false)] {
            let session = parse(&["--ask-before-install", value]).unwrap();
            assert_eq!(session.install_unasked, unasked, "{value}");
        }
        assert!(parse(&["--ask-before-install"]).is_err());

        let error = parse(&["--teir"]).unwrap_err().to_string();
        assert!(error.contains("--help"), "{error}");
    }
}
