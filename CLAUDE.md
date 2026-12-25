# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An MCP server for Bitburner, split in two: `mcp-server/` (Rust, on the host, spawned by the MCP client over stdio) and `ingame/` (TypeScript, a Netscript script that runs inside the game page and dials out to the MCP server over a websocket, because the page cannot accept connections). `README.md` has the shape; `docs/notes/2026-09-24-what-were-building.md` has the design and what's decided. Read both before changing the shape of either half.

Naming: the Rust half is "the MCP server". "Proxy" means the planned in-game stand-in for `NS` that records RAM use, not the Rust half.

## Commands

`mise run deploy` at the root builds both halves and restarts the daemon, which updates the game by itself. That's the whole loop after a change on either side, except for `src/shim.rs` and `src/main.rs`, which need the sessions restarted. `mise run build` only builds. A deploy cuts off tools that only read or wait, because they can start again. It waits for calls that can change something, and refuses if one takes longer than 35 seconds: try again then, instead of using `--force`.

The MCP server has `ingame/dist/mcp/mcp.js` built in, so build `ingame/` before running cargo, and again after changing it.

`playtest/` has one model play the game in a browser while another helps it with only our MCP server, to find out which tools are missing. It costs money to run, so ask first. `playtest/README.md` has the details.

`OPTIONS.md` documents the command line. `--help` prints it, and it's in the extension, so change it along with `session` in `mcp-server/src/main.rs`. A test checks that both have the same options.

`extension/` is the Claude Desktop extension: `manifest.json`, `pack.mjs`, which packs it from built binaries, and `try.mjs`, which starts the packed files like an app does. `pack.mjs` also makes an archive for each system with the program, which is an Agent Plugin too (<https://agent-plugins.org>). It uses version 1.0.0 of that format, which has fewer fields than the current one. CI (`.github/workflows/ci.yml`) runs every check on Linux, Windows and macOS, and drafts a release for a `v*` tag. `CONTRIBUTING.md` has the steps for a release.

`CHANGELOG.md` follows Keep a Changelog. Add what matters to users to `[Unreleased]` in the same commit, in their words, without spoilers, and for any AI app rather than Claude, because `extension/notes.mjs` puts a version's section into its release notes.

`ingame/` (Node 22, pinned in `ingame/mise.toml`):

- `npm install` once, then `npm run build` produces `dist/mcp/mcp.js` (Vite 8 on rolldown, one ES module)
- `npm run watch` rebuilds on change
- `npm test` runs `test/` with `node --test`, straight from TypeScript. Imports need their `.ts` extension, and only syntax that can be erased works
- `npm run typecheck` runs `tsc --noEmit` on `src/` and `test/`; neither Vite nor the tests type-check
- `npm run format` / `npm run format:check` (prettier; config is `.prettierrc` at the repo root)

`mcp-server/`:

- `cargo build` (`--release` for the binary an MCP client should spawn)
- `cargo clippy --all-targets -- -D warnings` and `cargo fmt` before committing
- `cargo test`, or `cargo test <name>` for one. Every test runs a JSON-lines client through a shim and a daemon: `tests/mcp.rs` is what the client sees, `tests/game.rs` adds a websocket playing the game, `tests/daemon.rs` is sharing and restarts, and `tests/program.rs` is the real binary. Tests that start programs stay out of `tests/daemon.rs`, because a starting program holds the other tests' ports for a moment. Keep MCP crate types out of them, so they survive replacing the crate
- `cargo run` is the shim, for the analyst tier unless you add `-- --tier player`: it speaks MCP on stdio and starts a daemon on `127.0.0.1:12526` if there isn't one; `BITBURNER_MCP_BIND` overrides. stdout carries only JSON-RPC.
- `target/release/bitburner-mcp restart` puts a release build into every open session, new tools included. Claude Code keeps the description of a tool it has already loaded, though, even after a reconnect. So a new option on an existing tool works in an open session, but the model only finds out in a new one, or if someone tells it. The daemon logs to `bitburner-mcp.log` in the system temp directory

## How the halves connect

MCP client, stdio (newline-delimited JSON-RPC), shim, websocket, daemon, websocket (one JSON frame per text message), `mcp.js`.

- The MCP server is one daemon behind a stdio shim per session (record 0003). The daemon (`mcp-server/src/daemon.rs`) owns MCP (record 0002), with the handler in `mcp-server/src/mcp.rs` on top of `rmcp`. The shim (`mcp-server/src/shim.rs`) relays, starts the daemon, and fails open requests when it goes away. Keep it small, and put behaviour in the daemon. A shim that's newer than the daemon replaces it, going by the version that `mcp-server/build.rs` makes. That's the release for a tagged commit. Any other build adds the number of commits, the commit, and the build time if something isn't committed, so a later build counts as newer. On Windows the daemon runs from a copy in the user's data folder (`own_copy` in `mcp-server/src/main.rs`), because Claude Desktop can't update an extension while a program in it is running.
- One port for everything: the game at `/`, shims at `/client`, `restart` at `/stop`. The first time, the game downloads `mcp.js` from `/mcp.js` with `wget` (`mcp-server/src/install.rs`), which is the only plain HTTP we speak. The daemon exits after a minute without shims.
- `tools.json` at the repo root is the catalog, an array of MCP tool definitions embedded at build time, each with a `tier`. `mcp-server/src/catalog.rs` filters by tier and checks arguments. It only knows required, known and typed arguments, and lists of simple values, and refuses to load a schema that uses more.
- `guide/` is the game's docs, built into the daemon and served by `read_guide`, which it answers itself (`"runs_in": "daemon"`). `guide/README.md` says how to refresh them.
- New players go through the game's own tutorial before they connect: the terminal takes no other commands during it, and restarting it kills `mcp.js`. So don't teach what it teaches. `guide/early/about/tutorial.md` is for helping someone who's stuck in it.
- `play_style` (`mcp-server/src/play_style.rs`) keeps how the player wants to be helped, in `play_style.json` in the user's data folder, and returns the advice for it. The daemon answers it. It's an ordinary tool because Claude Desktop's chat doesn't take skills or question forms from local servers.
- `read_api` is the reference for `ns`, and the daemon answers it too. `ingame/build/api.ts` makes it from `ingame/definitions/` during `npm run build`, for each version of the game there, once complete and once for new players. The game says its version in a `game` frame after `welcome`, and `closest` in `mcp-server/src/api.rs` picks the reference: its own, or the last one before it, or the oldest without a game. `LATE` in `api.ts` says what new players don't get. It only knows words, so read what's new for them when you add a version. In 3.0.2, half of a remark about Source-Files got past it.
- **Spoilers.** A session without `--late-game` belongs to a new player, until the connected game says `late_game`. Nothing we send it may name what comes later in the game or hint that there's something to give away, because clients can show a model's thinking. That goes for tool descriptions, errors and results as well as the guide, and it's why `NEW_PLAYER` in `mcp-server/src/guide.rs` only says what to do. `tests/guide.rs` checks it. Try the risky questions on a model again after changing `NEW_PLAYER`, `HOW_TO_HELP` or `guide/early/about/`.
- `install` runs in both halves (`"runs_in": "both"`), because the game stops `mcp.js` halfway. `mcp-server/src/augment.rs` calls `install_augmentations`, which asks and installs and never answers when it works. The game then starts `mcp/after_install.js`, which notes that it happened and starts `mcp.js` with the address it had. After that the daemon calls `installed` for the report, and `run_script`. No client can call the first two. It counts as a change all the way, so a deploy waits for it. `--ask-before-install` is a setting of the extension too. It gets there as text, and anything but `false` means that we ask.
- The game sends `late_game` once its player has finished a BitNode, which is when the game itself starts to talk about them. `ingame/src/late_game.ts` asks it in a script of its own, only where home has at least 32GB, and keeps a yes in `mcp/late_game.json`. The bridge sends it too, when it sees the screen where they pick a BitNode. In the MCP server it belongs to the connection, because the next one can be another save. Open sessions then get the other tools and pages, and one answer has `REACHED_LATE_GAME`. The way of helping stays, unlike with `--late-game`.
- `"needs": "late_game"` in `tools.json` hides a tool, or a single argument, from new players. `factions` uses it, and so do `faction` and `reputation_above` in `wait_until`. They're built on `ns.singularity`, which the game only allows in BitNode 4 or with Source-File 4, and which costs up to 16 times as much elsewhere. `node playtest/factions.mjs SAVE-IN-BITNODE-4 [SAVE-WITHOUT-ACCESS]` checks it in the real game, for free.
- With `--sync` too, `mcp-server/src/sync.rs` copies what changed in the folder before each call to the game, and adds a note to the call's result. `push_script` doesn't exist then.
- `push_script` only exists with `--scripts FOLDER`. The daemon reads the file (`mcp-server/src/scripts_folder.rs`) and hands its text to the game's `write_file`, so that tool's rules apply. It's the only thing we read from the player's computer, so keep the checks on the path strict.
- A session's tier comes from its shim: `bitburner-mcp --tier writer` or `--tier player`, or analyst without it. The analyst reads the game and files, the writer also writes files, and the player also runs things.
- The frames are in `mcp-server/src/protocol.rs`. The game opens with `hello` and its version, which is the release and a hash of the code (`ingame/build/stamp.ts`). If that isn't the version the daemon has built in (`mcp-server/src/script.rs`), `outdated` sends the game the right script.
- `ingame/src/updater.ts` writes that over its own file, starts it, and stays until `replaced` says it has taken over. If that fails, it puts its file back and says why in `update_failed`, which is what calls then answer.
- `hello`, `outdated`, `update_failed` and `replaced` can never change shape, because versions that differ use them to update each other.
- The release version is in `Cargo.toml` and `ingame/package.json`, which move together. A test checks it.
- The MCP server sends calls as they come and matches answers by id. Keeping `ns` calls from overlapping is the game's job.
- One game at a time, and the newest wins; the old one gets `replaced` and must not reconnect. Calls are never retried, because a failed one may still have happened.
- `admit` in `mcp-server/src/daemon.rs` checks `Origin`, so web pages can't pose as the game or act as a client. `/mcp.js` follows the same rule.
- In the game, `ingame/src/connection.ts` speaks the protocol and `ingame/src/tools/` has one file per tool. A test checks that the tools match `tools.json`. Calls can overlap, so a tool queues its own `ns` calls.
- `--may-ask writer` or `--may-ask player` shows a session the tools up to that tier, and `mcp-server/src/permission.rs` asks the player before it lets a call above `--tier` through. The game half is `ingame/src/tools/ask_permission.ts`, which shows the dialog and keeps the answer in `mcp/permission.json`, so it belongs to the save. No client can see or call that tool, and `write_file` can't write in `mcp/`, so a model can't answer for the player. A script it may run could, but by then they've allowed everything.
- `ingame/src/runner.ts` runs code as a script of its own, so its mistakes can't kill `mcp.js` and it gets its own RAM, which comes back afterwards. `run_code` runs what it's given that way. So does `run_script` in several steps to keep each one under 3GB, and so should any new tool that needs more than a little RAM, because `mcp.js` never gives back what it claims. Their code is text, or `mcp.js` would be charged for the names in it.
- A script that never pauses freezes the page, `mcp.js` included, and nothing in it can end that. So the daemon sends `ping` before each call and once a second during one, and a page that isn't frozen answers `pong`. (Browsers answer the websocket's own ping even while a page is frozen.) After 15 seconds without a sign of life, a call fails, and one that wasn't sent yet never is, because a frozen page would run it when it comes back. Calls with `may_take_seconds` wait for two minutes, since a page with thousands of scripts can freeze for over a minute and recover. A game that came back in the last ten minutes counts as slow, and one that's silent for two minutes as probably stuck. `mcp-server/src/frozen.rs` has what we say about it. A plain reload starts the same scripts again, so it's always about restarting without them. It isn't always a script: on 2026-12-24 the game froze three times just as its window became visible again, for up to six minutes, and recovered. So the texts ask about that first. The likely cause is the animation of the skill bars (`StatsProgressBar.tsx` in the game), which isn't confirmed in the game yet. `node playtest/frozen.mjs` checks it in the real game, for free.
- `mcp-server/src/loops.rs` looks for loops that would freeze the game: ones that never end, have no way out, and can go round without an `await`. `run_script`, `run_code` and `then` of `install` refuse those, and saving only notes them. It parses with `oxc`, because the game takes TypeScript too. When changing the rules, run it over real scripts again: a check that's often wrong gets ignored. Loops with a `break` or `return` are left alone for that reason.
- A call gets 30 seconds from the daemon, and a script 25 from the runner. A tool that's slow on purpose, like `watch`, needs both `may_take_seconds` in `tools.json` and the runner's `extraMs`. It also has to pass on its `signal`, so that its script stops when the call is cancelled.
- `screen` reads the game's page, which is the only way to know what the player is looking at. It costs no RAM, because it gets `document` by a string. The page has hidden text that would be a spoiler, so it only returns what's visible. It depends on how the game builds its page: `node playtest/screen.mjs` checks it in the real game, for free.
- When the game stops `mcp.js`, `ingame/src/bridge.ts` stays on the page and still answers `screen`, and nothing else. That's for the tutorial, for screens without a terminal, and after a reset. It compares the page before and after to tell those from the player stopping it, which is the off switch: if it can't tell, it goes. The MCP server talks to whoever connected last, so `mcp.js` stops an old bridge before anything else. The one thing the bridge does is enter `mcp.js`'s command in the terminal again after a reset, if the player has said yes to that (`ingame/src/restart.ts`, kept in `mcp/restart.json`). It can't ask, so `mcp.js` does, the first time it's back after an install. `node playtest/bridge.mjs` checks it in the real game, for free.
- A script's log says how it ended, unless it called `ns.disableLog('ALL')`. Then `ingame/src/ending.ts` reads the reason from the error box on the page, which the game shows for one script at a time. The rest are on the Active Scripts page, in the Recent Errors tab.
- The game logs every `ns.sleep` of a script that hasn't turned that off, so a stuck script can still have a busy log. `stalled_minutes` in `wait_until` leaves those lines out. A log keeps 50 lines unless the player changes that.
- `servers` looks from `mcp.js` itself until something has paid for `ns.run`, and again when home has no room for a script, because a new player's 8GB fill up fast. Its code is text either way, and each piece lists the functions it claims. `test/ram.test.ts` checks those lists.
- `ingame/src/on_demand.ts` has the `ns` functions we only pay for once they're used, by claiming RAM with `ns.ramOverride`. That keeps `mcp.js` at 2.1GB until then. Add any that not every session needs there, as strings.
- The port lives in exactly two places: `DEFAULT_PORT` in `mcp-server/src/install.rs` and `DEFAULT_URL` in `ingame/src/main.ts`. Change both.
- stdin EOF ends the shim. The game gets 6 seconds to find a new daemon before a call says it isn't connected; keep that above `RECONNECT_MS` in `ingame/src/main.ts`.

## Constraints from the game

The reference is `../bitburner-src`, checked out at `v3.0.2`. The web version runs that. Steam was still on 3.0.1 on 2026-12-22, so check what's new in `git diff v3.0.1 v3.0.2` before relying on it. Its `dev` branch pre-bumps `package.json` to the next version, so the number there is not a release. Verify there rather than from memory when something looks off.

- **No overlapping Netscript calls.** `checkEnvFlags` in `src/Netscript/NetscriptHelpers.tsx` runs on every `ns` call and kills the script if another async `ns` call is still pending. `asleep` is exempt and never marks itself as running, which is why `main` parks on `ns.asleep` or plain promises while the websocket handlers do the work. So every `ns` call except `asleep`, `ns.print` included, goes through the one queue `main` makes (`ingame/src/queue.ts`). It outlives connections, because a call from the last one may still be running.
- **Static RAM.** `src/Script/RamCalculations.ts` walks the bundle's AST: every referenced `ns.*` function adds its cost (`src/Netscript/RamCostGenerator.ts`), and the identifiers `window` and `document` add 25GB each. Keep them out of the bundle, dependencies included. It goes by name alone, so a local variable called `run` or a property called `connect` costs what the `ns` function does; `test/ram.test.ts` lists what we mean to pay for. Check the cost with `mem mcp/mcp.js` in the game or the Remote File API's `calculateRam`.
- **One file.** The game loads a script as a single blob-URL ES module on the main thread (`src/NetscriptJSEvaluator.ts`). The build must emit exactly `dist/mcp/mcp.js`: no chunks, no dynamic imports. The entry point contract is `export async function main(ns)`.
- **Kill semantics.** Killing the script runs the `ns.atExit` handler (which closes the socket) and makes the next `ns` call throw `ScriptDeath` (`src/Netscript/ScriptDeath.ts`). A catch-all around `ns` calls in a tool handler must rethrow it, or the script turns into a zombie that keeps answering requests.
- **Types.** `ingame/definitions/` has the definition file of each version that people play, byte-identical to `src/ScriptEditor/NetscriptDefinitions.d.ts` at that tag. Never copy it from `dev`, which is ahead of the release. The running game serves its own through the RFA `getDefinitionFile` method. `@ns` resolves to the oldest one, so `mcp.js` can't use a function that some players don't have. That version is named in `ingame/tsconfig.json`, `ingame/test/tsconfig.json`, `ram.test.ts` and `api.test.ts`, and in `tests/guide.rs`, so change them when you add or drop one. The guide is the same for every version, so its pages mustn't use functions that Steam doesn't have. The folder is excluded from prettier.
- **Target.** Electron 41 is Chromium 146, so `build.target` is `esnext` and nothing is downlevelled. Vite 8 bundles with rolldown and transforms with oxc: the config keys are `build.rolldownOptions` and `oxc`, not `rollupOptions` and `esbuild`.

## Neighbouring repos

- `../bitburner-src`: game source. Entry points worth knowing: `src/RemoteFileAPI/` (the outbound-websocket precedent and the file-push protocol on port 12525) and `electron/` (window preferences and the preload, which is why the page has no Node access).
- `../bitburner-scripts`: the user's own game scripts. Its `bitburner-filesync` config pushes `dist/` into the game over port 12525; pointing it at `ingame/dist` is one way to load `mcp/mcp.js` the first time.

## Conventions

### Conventions have an owner

Every convention in this repository is owned by one document, and the rest are
restatements. The ADR rules are owned by
[`docs/decisions/README.md`](docs/decisions/README.md); what appears here and in
[`CONTRIBUTING.md`](CONTRIBUTING.md) restates it. Change the owner first, then
every restatement. A restatement that has fallen behind is worse than none,
because it is read with the same confidence as the owner.

Anything normative -- a convention, a gate, a process, anything that changes
what someone does -- has to reach `CONTRIBUTING.md`. Write it there for a human
contributor and here for an agent where the register differs, but never
introduce a rule here that a contributor reading only `CONTRIBUTING.md` would
miss. A rule sequestered in an agent's briefing is a rule the people doing the
work never saw.

### Architecture decision records

Decision records live in [`docs/decisions/records/`](docs/decisions/records/),
one per file, `NNNN-kebab-case-title.md`. They are **living documents** --
edited to stay current rather than frozen on acceptance, because git is the log
and the document is the projection. New information goes in as a **dated
addition marked as arriving after the decision**, never as a silent revision of
the original reasoning. A record whose last row is still `Drafted` is exempt --
it has not made a decision yet, so edit it freely without dating anything, and
the test is the status row rather than whether a pull request is open. Read the
directory as the current state of this repository's decisions.
[`0001-recording-important-decisions.md`](docs/decisions/records/0001-recording-important-decisions.md)
argues for all of it; [`README.md`](docs/decisions/README.md) one level up has
the rules, and where a conflict or trade-off came up it belongs in the section
it concerns rather than a changelog at the bottom.

A record's status is a **dated transition log** in a collapsed `<details>` block
at the top of the file, with the current state in the `<summary>` line:

```markdown
<details>
<summary><strong>Status:</strong> Implemented 2026-11-03</summary>

| Date       | Transition  |
| ---------- | ----------- |
| 2026-09-10 | Drafted     |
| 2026-09-24 | Accepted    |
| 2026-11-03 | Implemented |

</details>
```

Transitions are `Drafted` (replacing a separate `Date` field), `Accepted` (a
commit before the record's PR merges), `Implemented` (the PR that finishes the
work), `Superseded by NNNN`, and `Deprecated`. The last row is the current state
and the summary restates it.

Two things the log is **not**. It is not an edit log -- only state transitions go
in it, and changes to a record's content are dated additions in the body next to
the reasoning they concern. It is not a changelog at the bottom -- it records
state, never reasoning, which is what keeps it consistent with writing conflicts
and trade-offs into the section they belong to. A row that wants a sentence of
explanation means that sentence belongs in the body.

Editing versus superseding: edit while the decision is still the decision; write
a new record when someone following the old one would now do the wrong thing.
Mechanically -- if the change can be a dated addition it is an edit; if it means
deleting a claim someone may have acted on, the old claim earns its own record.

**Any code that produces concrete data used in the argumentation of an ADR must
be committed somewhere a reader can run it** -- a number quoted in an ADR has to
be re-derivable from a checkout, or the record is asserting rather than arguing.
Which of two homes depends on one question -- can a reader run it from a share
link?

- **Needs this project's code** → the sub-project at
  [`docs/decisions/experiments/`](docs/decisions/experiments/), as an entry
  point named after the record (`0001-some-decision`), run with the command its
  README names. A dependency added there goes through the same checks as the
  rest of the repository; not publishing it is no reason to skip that.
- **Needs anything else the playground cannot run** → the same sub-project, on
  the same terms. Most often a dependency the service does not carry: what a
  playground can run is a property of the named service, not of the language, so
  judge it per experiment. Take this route because the playground cannot run the
  thing, not because adding a dependency locally is quicker. The dependency
  leaves when the experiment does -- struck from the manifest in the same commit
  on the delete exit, deliberately adopted as a permanent dependency of the
  benchmark or test suite on the promote exit.
- **Needs only what the playground can run** (the toolchain, its standard
  library, and any dependency the service supplies) → a share link on the
  playground named in `docs/decisions/README.md`, recorded in the ADR. This is
  also the only route for a build-time experiment: a case that must _fail_ to
  compile or type-check cannot be an experiment entry point, because a
  sub-project that does not build breaks the project's build. If the README
  names no playground, everything that builds goes in `experiments/`, and a
  must-fail case is recorded in the ADR as the four parts below with the
  provenance line cut to `TOOL VERSION (released DATE)` and no link -- as is a
  must-fail case needing something the playground cannot supply.

**Develop the experiment locally and mint the link last.** Run it with the
local toolchain against a file in your scratch directory until it produces the
result the record will quote, and only then create the share link. Never mint
one to find out what happens, and never rework an experiment after minting --
the superseded links stay live and nobody can collect them. **At most one share
link a minute**; if a record needs more than that, ask the user to mint them
rather than minting them faster.

A playground record is four parts in a fixed order: a bolded label saying what
it demonstrates, the source in a code block, its output in a `text` block, and a
provenance line as a blockquote beneath them --

```text
> TOOL VERSION (released DATE) - output checked DATE - [PLAYGROUND](URL)
```

Keep the fences bare; the blockquote is only the provenance line, which renders
muted. Both dates are load-bearing: the released date belongs to the toolchain
that produced the quoted output, the checked date is when the link was last
confirmed to still produce it. **The version stamp is required and is checked in
review** -- a link that names a channel rather than a version drifts, and
without the stamp a reader cannot tell whether the toolchain moved or the record
was wrong. `docs/decisions/README.md` has the skeleton.

An experiment is maintained while the decision it serves is still being argued
or built, and leaves the moment that decision is done -- which the record dates
exactly, in the `Implemented` row of its status log, or in the `Deprecated` row
if the decision was withdrawn rather than built. It goes by one of two exits --
**deleted** (it measured internals the ADR replaced; an entry point that no
longer builds is deleted, not repaired, and the ADR cites the commit that
produced its numbers) or **promoted** (it still answers a live question, so it
stopped being research: a measurement worth re-running moves to the benchmark
suite, a property we promise moves to the test suite). It never lingers.

So do not fix up an experiment that the project's checks break on without first
checking whether its record has logged `Implemented` or `Deprecated`; most
records argue for changing the internals the experiment was measuring, and
breaking is the expected end of its life. The sub-project is a staging area,
not an archive, and should trend toward empty.

### Research is evidence, not a test

**Do not write tests to motivate an ADR.** A test written against the structure
an ADR exists to replace has to be rewritten when the change lands: it guarded
nothing and only enlarged the diff. Support the argument with an experiment in
`docs/decisions/experiments/`, and let the existing suite keep checking that
behaviour did not change while the internals did.

[`CONTRIBUTING.md`](CONTRIBUTING.md) states this for human contributors, and
carries process that never appears here. Read it before changing how anything
in this repository is done -- it is not a restatement of this file, and treating
it as one is how a convention ends up in only one of the two.
