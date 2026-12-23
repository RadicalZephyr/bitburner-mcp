//! Checks that what `ingame/` builds is there to build in, lists the guide's
//! pages, and works out our version.

use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;
use std::{env, fs, io};

const SCRIPT: &str = "../ingame/dist/mcp/mcp.js";
const API: &str = "../ingame/generated/api.json";
const GUIDE: &str = "../guide";

fn main() -> io::Result<()> {
    println!("cargo::rustc-env=BUILD_VERSION={}", version());

    for built in [SCRIPT, API] {
        println!("cargo::rerun-if-changed={built}");
        if !Path::new(built).exists() {
            println!(
                "cargo::error=the game script isn't built yet: run `npm install && npm run build` \
                 in ingame/ first, or `mise run build` at the root"
            );
        }
    }

    println!("cargo::rerun-if-changed={GUIDE}");
    let mut code = String::new();
    for (name, folder) in [("EARLY", "early"), ("LATE", "late")] {
        let root = fs::canonicalize(Path::new(GUIDE).join(folder))?;
        let mut files = Vec::new();
        find(&root, &mut files)?;
        files.sort();
        writeln!(code, "const {name}: &[(&str, &str)] = &[").unwrap();
        for file in files {
            let page = file.strip_prefix(&root).unwrap().with_extension("");
            let page = page.to_str().unwrap().replace('\\', "/");
            writeln!(code, "    ({page:?}, include_str!({file:?})),").unwrap();
        }
        writeln!(code, "];").unwrap();
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("pages.rs"), code)
}

/// The release, if this is exactly what was tagged as one. Any other build says
/// how many commits there are, which one it is, and when it was built if there
/// are changes that aren't committed. Semver compares those in that order, so a
/// later build counts as newer. Commits since the tag wouldn't do: that starts
/// over with each one. Without git it's the release.
fn version() -> String {
    let release = env::var("CARGO_PKG_VERSION").unwrap();
    // Everything that goes into the program, and what says which commit it is.
    // Cargo runs this every time for one that doesn't exist.
    let sources = [
        "src",
        "Cargo.toml",
        "Cargo.lock",
        GUIDE,
        "../tools.json",
        "../OPTIONS.md",
    ];
    let git_files = [
        "../.git/logs/HEAD",
        "../.git/refs/tags",
        "../.git/packed-refs",
    ];
    for path in sources.into_iter().chain(git_files) {
        if Path::new(path).exists() {
            println!("cargo::rerun-if-changed={path}");
        }
    }

    let Some(commit) = git(&["rev-parse", "--short=8", "HEAD"]) else {
        return release;
    };
    // Like v0.1.0-rc.2-6-gd67520a.
    let since_tag = git(&["describe", "--tags", "--long", "--match", "v*"])
        .and_then(|name| name.rsplit('-').nth(1)?.parse::<u32>().ok());
    let changed = git(&[
        "status",
        "--porcelain",
        "--",
        ".",
        "../ingame",
        GUIDE,
        "../tools.json",
    ])
    .is_some_and(|files| !files.is_empty());
    if since_tag == Some(0) && !changed {
        return release;
    }
    let commits = git(&["rev-list", "--count", "HEAD"]).unwrap_or_else(|| "0".to_owned());
    let mut version = format!("{release}+{}.g{commit}", commits);
    if changed {
        let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
        write!(version, ".dirty.{}", now.unwrap().as_secs()).unwrap();
    }
    version
}

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    output.status.success().then(|| text.trim().to_owned())
}

fn find(folder: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            find(&path, files)?;
        } else {
            files.push(path);
        }
    }
    Ok(())
}
