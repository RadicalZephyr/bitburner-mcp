//! Checks that what `ingame/` builds is there to build in, and lists the guide's pages.

use std::fmt::Write;
use std::path::{Path, PathBuf};
use std::{env, fs, io};

const SCRIPT: &str = "../ingame/dist/mcp/mcp.js";
const API: &str = "../ingame/generated/api.json";
const GUIDE: &str = "../guide";

fn main() -> io::Result<()> {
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
