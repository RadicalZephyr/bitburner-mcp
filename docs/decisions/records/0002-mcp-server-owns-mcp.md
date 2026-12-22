# 0002 -- The MCP server owns MCP

<details>
<summary><strong>Status:</strong> Implemented 2026-12-21</summary>

| Date       | Transition  |
| ---------- | ----------- |
| 2026-11-22 | Drafted     |
| 2026-11-23 | Accepted    |
| 2026-12-21 | Implemented |

</details>

## Context

The game page can't accept connections, so the project is two halves: a Rust
binary on the host that the MCP client spawns over stdio, and a Netscript
script inside the game that dials out to it over a websocket. Something has to
own the MCP protocol, and the skeleton put it in the game. The Rust half is a
dumb pipe that relays JSON-RPC lines and never parses them, and `mcp.js`
answers everything.

Three things make that the wrong way round.

**The first thing a newcomer sees is the game not running.** The guide is
for players who can't program, installed as a Claude Desktop extension. Most
of the time they open Desktop before they've opened Bitburner, or before
they've run the script. With the game owning MCP, the client's `initialize`
sits in the relay's backlog until the game connects, so the client hangs or
times out with nothing useful to say. The answer that helps is "open
Bitburner and run `mcp/mcp.js`", and only the host side is there to give it.

**The game side restarts and the client doesn't.** Installing augmentations
kills every script, and so does reloading the game. A fresh `mcp.js` has never
seen the client's `initialize`, so either the relay replays the handshake,
which means parsing MCP, or the session breaks every time the player installs.

> **2026-11-23 (after the decision):** this reason only holds for clients
> that still use the handshake. MCP `2026-07-28` replaced `initialize` with
> per-request `_meta` (SEP-2567), so a client on that version has no session
> to lose when the game reconnects. `rmcp` 3.11.0 documents this as
> `ProtocolVersion::NO_INITIALIZE`. A spike against it also showed that a
> client sending `initialize` for `2026-07-28` is negotiated down to
> `2025-11-25`, the newest version with a handshake. Clients on `2025-11-25`
> and older still lose their session, and the other two reasons don't depend
> on the handshake, so the decision stands.

**Tiers have to be enforced before anything reaches the game.** The tier
switch (analyst, pair programmer, player agent) is a promise that a tier the
player turned off can't be reached. Filtering `tools/list` and refusing
`tools/call` means reading MCP on the host. Once the host has to parse MCP
anyway, keeping it a pipe buys nothing.

## Decision

The MCP server, the Rust half in `mcp-server/`, owns MCP. It answers the
handshake, serves a fixed tool catalog filtered by tier, and validates calls
against it. The game only executes tools.

- The catalog comes from one definitions file that both halves read at build
  time, so a tool's name and schema are written once.
- The MCP server and the game talk over a small protocol of our own, not MCP.
  It opens with a version check, and a mismatch tells the game side to update
  instead of guessing.
- A tool call made while the game is disconnected returns a tool error
  telling the player to open Bitburner and run `mcp/mcp.js`. It doesn't hang
  and it doesn't queue.
- The transport to the client stays stdio.

## Consequences

What this buys:

- The handshake and `tools/list` work with no game at all, so a client
  connects cleanly, and a newcomer gets told what to do next.
- The client's session outlives the game side. Reloads and augmentation
  installs cost a reconnect on the websocket, not a broken MCP session.
- Tiers are enforced in one place that the game can't route around.
- Protocol handling is ordinary Rust, testable with `cargo test` and no game
  running. That matters because testing in the game means a human pushing
  files and typing `run`.
  > **2026-12-22 (after the decision):** a session can also have tools it may
  > only use once the player allows them, with `--may-ask`. A newcomer who
  > installs this in Claude Desktop never edits a config, so the player answers
  > a dialog in the game instead. The MCP server still does the enforcing: it
  > asks the game before each such call, and the game only passes on what the
  > player said. The answer is a file in the save, so it goes where the save
  > goes, and a new game starts without it. A script the player runs could
  > write that file, but a script can already do everything it allows.
- Tool descriptions and schemas cost no game RAM. This is small, since strings
  are free in the RAM calculation, but it keeps the resident script about
  executing tools and nothing else.

What it costs:

- Each tool has two halves in two languages: its definition on the host, its
  implementation in the game. The shared definitions file keeps the names and
  schemas honest, but nothing stops the two from disagreeing about behaviour.
- We now own a second protocol and its versioning. The game side can be older
  or newer than the MCP server: a player updates one and not the other, or
  their save holds stale files. The version check is what keeps that from being
  a silent failure.
- The MCP server is no longer a pipe, so it has to keep up with MCP itself:
  protocol versions, capabilities, and whatever the clients we care about
  actually send.
- A call that's in flight when the game drops needs an answer of its own,
  distinct from "not connected".

## Alternatives considered

**The game owns MCP, and the host side is a filtering pipe.** This is what the
skeleton does, minus the filtering. The handshake still hangs until the game
connects, and filtering tiers means parsing MCP on the host anyway, so the
host side ends up understanding the protocol without getting any of the
benefits of owning it.

**Split: the MCP server handles the handshake and passes the game's tool list
through.** The client would connect straight away with an empty tool list,
then get tools once the game connects. This depends on clients honouring
`notifications/tools/list_changed` and re-fetching, and we can't assume that
of every client. A newcomer who sees no tools has no way of knowing they
should start the game.

**A long-lived daemon speaking Streamable HTTP.** This would let several
clients share one game and survive client restarts. It's a transport question,
not an ownership one, and either owner would work over it. The Desktop
extension wants stdio, so stdio stays. If we revisit the transport later, the
MCP server owning MCP makes the switch easier, not harder.

> **2026-12-21 (after the decision):** 0003 takes up the daemon without the HTTP.
> What the client starts over stdio becomes a shim in front of a shared daemon,
> and the daemon is the MCP server this record is about.

## Open questions

- The format of the definitions file, and how each half reads it at build
  time.
- The shape of the game protocol beyond the version check: frames, ids,
  errors, and what a call in flight gets when the game drops.
- Whether to build on an MCP crate such as `rmcp` or answer the handful of
  methods we need by hand.

> **2026-12-21 (after the decision):** the last question is settled. We build on
> `rmcp`. The tests run on the wire and use none of its types, so replacing it
> stays cheap.
>
> So is the shape of the game protocol. The game's `hello` carries its version,
> which has to equal the MCP server's, and calls are matched to answers by id. A
> call in flight when the game drops fails at once, saying it may or may not have
> finished, and is never retried. The frames are in
> `mcp-server/src/protocol.rs`.
>
> And the definitions file is `tools.json`, an array of MCP tool definitions
> with a `tier` added to each. The MCP server builds it in. The game doesn't
> read it: a test checks that it has the same tools, which was enough.
>
> Only two tiers exist so far, analyst and player. `run_code` is player only,
> because it can do whatever a script can, so a pair programmer who had it would
> be a player. The pair programmer will write script files and leave starting
> them to the person. That tier comes when it has a tool.
>
> Later the same day the pair programmer arrived as the `writer` tier, with
> `write_file`. Reading files went to the analyst, because it changes nothing
> and advice about a script is better for having seen it.
