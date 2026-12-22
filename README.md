# bitburner-mcp

An MCP server that lives inside a running Bitburner game, so a model can
read and act on live game state through the Netscript API instead of
guessing from screenshots or save files.

Status: walking skeleton, 2026-12-21. An MCP client can read the player's
state and files, write scripts, and run JavaScript in the game.

## Shape

Two pieces, two languages.

```
MCP client --stdio--> shim --websocket--> daemon <--websocket-- mcp.js
                      (mcp-server: Rust, on the host)     (ingame: TypeScript, inside Bitburner)
```

- `ingame/` builds `dist/mcp/mcp.js`, a single-file Netscript script. It runs
  inside the game page and dials out to the MCP server.
- `mcp-server/` builds `bitburner-mcp`. An MCP client spawns it and talks
  MCP over stdio. What it spawns is a shim: it passes messages to a daemon
  that every session shares, starting it if need be, and the daemon
  accepts the game's websocket.
- `tools.json` is the tool catalog, an array of MCP tool definitions
  built into the MCP server.

The MCP server owns MCP: it answers the handshake, serves the tool
catalog, and says what to do when the game isn't connected. The game will
only execute tools, over a small protocol of our own, whose frames are in
`mcp-server/src/protocol.rs`. `docs/notes/2026-09-24-what-were-building.md` has the why.

The split exists because the game page cannot listen for connections.
Bitburner's Electron 41 renderer runs with context isolation and a
preload that exposes only save/export IPC, so an outbound websocket is
the only channel. This is the same trick the game's own Remote File API
uses.

The in-game half is a Netscript script rather than something injected
into the page because `ns` is the supported, structured view of game
state. Reaching into the React internals is the alternative, and it
breaks on every release.

## What the game imposes

Read from `bitburner-src` at `v3.0.1`; file paths are in `CLAUDE.md`.

- RAM is the budget. A script pays 1.6GB to exist plus a static cost for
  every `ns` function it references. The identifiers `window` and
  `document` cost 25GB each. So the tool surface is the RAM footprint,
  and a broad server probably has to dispatch work to short-lived helper
  scripts via `ns.run` rather than reference everything itself.
- Netscript calls must not overlap. While one async `ns` call is pending,
  any other `ns` call kills the script. `ns.asleep` is the one exception,
  which is why the main loop parks on it and websocket handlers do the
  work. Every other `ns` call goes through a queue.
- A script is one ES module loaded from a blob URL on the main thread,
  exporting `main(ns)`. `WebSocket` is available; the bundle must be one
  file with no dynamic imports.
- Electron 41 is Chromium 146, so the bundle targets `esnext` and nothing
  is transpiled.

## Building

With [mise](https://mise.jdx.dev), once `npm install` has run in `ingame/`:

```bash
mise run build
```

That builds the game script and then the MCP server, which has the script
built in. By hand it's `npm run build` in `ingame/` (Node 22, pinned in
`ingame/mise.toml`), then `cargo build --release` in `mcp-server/`, in
that order.

`npm test` and `npm run typecheck` in `ingame/` check the game half, and
`cargo test` in `mcp-server/` the other. Neither needs a game.

## Running

For Claude Desktop on Windows or Linux, get the `.mcpb` file from the
[releases](https://github.com/RadicalZephyr/bitburner-mcp/releases) and
double-click it. Claude tells you the rest. What follows is for other clients
and for working on it.

1. Register the MCP server with your MCP client as a stdio server, e.g.
   `claude mcp add bitburner -- /path/to/bitburner-mcp`. The daemon it
   starts listens on `127.0.0.1:12526` (`BITBURNER_MCP_BIND` overrides),
   logs to `bitburner-mcp.log` in the system temp directory, and exits a
   minute after the last session closes.

   That gives the client the analyst tier. Add `--tier` and another one
   after the path for more. Each has everything the ones before it do:

   - `analyst` reads the player's state, income, servers, files and logs,
     and never changes anything of theirs.
   - `writer` also writes files, but you run them. It has to say so to
     replace one.
   - `player` also starts and stops scripts with `run_script`, and has
     `run_code`, which can do anything a script can.

   Add `--may-ask` and a tier to let you decide that later, in the game. The
   model then gets that tier's tools too, but the first time it uses one,
   the game asks you whether to allow it. A yes counts for that save from
   then on. To take it back, `rm mcp/permission.json` in the game's
   terminal.

   If you keep your scripts in a folder on your computer, add `--scripts`
   and its path. Writers and players then get `push_script`, which copies
   a file from there into the game, so the model doesn't have to send its
   text. It reads nothing outside that folder.

   Add `--sync` as well to skip that step: whatever changed in the folder
   is copied into the game before each of the model's calls. The folder
   always wins, so an edit made in the game's own editor gets lost, and
   nothing is ever deleted from the game.

   The first time, the model asks how much you've programmed, and whether
   you want to learn to write scripts, write them together, or have them
   written for you. The
   answers are kept on your computer, for every session. Tell it when they
   change.

   Every tier has the guide, which is the game's own docs, and a reference
   for the `ns` functions. They assume a new player, and leave out what
   comes later in the game. If you've been there, add `--late-game` for the
   rest of it.
2. With a session open, type these in the game's terminal, the second one
   once the first has finished:

   ```
   wget http://localhost:12526/mcp.js mcp/mcp.js
   run mcp/mcp.js
   ```

   The terminal doesn't take them during the tutorial. In the web version,
   the browser asks whether the page may access your device or local
   network, and you have to allow it.

   The script connects, and reconnects every 5s if the MCP server goes
   away. Kill it to stop. Installing augmentations stops it too, so run it
   again after that.

You only download `mcp.js` once. When the MCP server has a different
version, it sends the game its own copy, and `mcp.js` replaces its file
and starts the new version. This happens in every tier, including the
analyst's: that one file is the only thing it ever changes. It needs up to
3.6GB of free RAM for a moment, and if there isn't enough, tool calls say
so until there is.

So after changing something, `mise run deploy` is all it takes: it builds
both halves and restarts the daemon behind every open session, and the
game updates itself. While a session is in the middle of `watch` or
`wait_until`, it refuses, because it would cut that off. `--force` does it
anyway.

To smoke test the MCP server without a client, run it in a terminal and
type `{"jsonrpc":"2.0","id":1,"method":"ping"}`. It answers
`{"jsonrpc":"2.0","id":1,"result":{}}`.

## Spoilers

Without `--late-game`, nothing this server sends says what comes later in
the game, and it asks the model to stick to the guide. That's as far as it
can go. The model may know the game from its training, so it can still give
something away, in an answer or in thinking that your client shows.

In practice it holds back until it's pressed. Insisting gets past it, and
so can asking several questions about the ending in a row, which it takes
as wanting to know. If you don't want spoilers, tell the model so, plainly.

## Open questions

The four that used to be here are settled in
`docs/notes/2026-09-24-what-were-building.md`, which also lists what's
still open.

## Licence

Apache 2.0, in [`LICENSE`](LICENSE). The exception is what comes from the
game: its docs in `guide/early/` and `guide/late/`, apart from
`guide/early/about/`, and `ingame/NetscriptDefinitions.d.ts`. Those are under
the game's own licence, in [`guide/LICENSE`](guide/LICENSE): Apache 2.0 with the
Commons Clause, so nothing that includes them may be sold. That goes for the
built server and the extension too.
