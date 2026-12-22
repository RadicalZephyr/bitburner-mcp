//! Checks that there's a game script to build in.

const SCRIPT: &str = "../ingame/dist/mcp/mcp.js";

fn main() {
    println!("cargo::rerun-if-changed={SCRIPT}");
    if !std::path::Path::new(SCRIPT).exists() {
        println!(
            "cargo::error=the game script isn't built yet: run `npm install && npm run build` \
             in ingame/ first, or `mise run build` at the root"
        );
    }
}
