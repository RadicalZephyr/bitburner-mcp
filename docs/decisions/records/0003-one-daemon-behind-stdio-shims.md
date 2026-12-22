# 0003 -- One daemon behind stdio shims

<details>
<summary><strong>Status:</strong> Accepted 2026-12-21</summary>

| Date       | Transition |
| ---------- | ---------- |
| 2026-12-21 | Drafted    |
| 2026-12-21 | Accepted   |

</details>

## Context

An MCP client starts a stdio server for each session, and each of ours wants the
one port the game dials. The first session to start gets the game. Every other
session is told the port is taken, even if the first one is idle in another
window. One person with two sessions open hits this, and so does a player with
both Claude Desktop and Claude Code.

It also makes the MCP server slow to work on. The process belongs to the
session, so trying a change means restarting every session that uses it.

The game can't solve this by listening, because its page can only dial out.
Something on the host has to hold the port for everyone.

## Decision

The MCP server becomes a daemon that every session shares. What the client
starts over stdio is a shim: it connects to the daemon and passes messages
through.

- **The daemon owns everything 0002 gave the MCP server**: MCP, the catalog, the
  tiers and the game connection. It's one process per port.
- **The shim starts the daemon** if it can't reach one. Holding the port is the
  lock, so if two shims start one each, the second daemon exits. Nobody has to
  install, start or stop a service.
- **The daemon exits by itself** a minute after the last shim leaves.
- **Shims and the game use the same port**, on different paths. The daemon
  refuses any shim connection that carries an `Origin`, because only a web page
  sends one.
- **The shim knows as little MCP as possible.** It tracks which requests are
  open, and when the daemon goes away it fails them and connects to the next one.
  It replays nothing.
- **The tier comes from the shim** when it connects, because it's a setting of
  the client. The daemon enforces it for that connection.
- **A newer shim replaces an older daemon**, never the reverse, or two installed
  versions would keep replacing each other.

  > **2026-12-22 (after the decision):** this was only built for 0.1.0-rc.2.
  > The daemon says its version in a header of every handshake, and rc.1, which
  > doesn't, counts as older. If a session is waiting for something in the game,
  > the newer shim joins the old daemon instead, because replacing it would cut
  > that off, and the next session tries again. Clients that use the handshake
  > still lose their shim when the daemon is replaced.

## Consequences

What this buys:

- Any number of sessions share one game, and closing one doesn't affect the rest.
- Nearly all of the code is in the daemon, so a change reaches open sessions by
  restarting it. That includes new tools: the daemon tells each client that
  starts listening that its tools may have changed, and the client asks again.
- The game script doesn't change. It still dials one port and holds one
  connection.

What it costs:

- There's a background process, started by something the user didn't run
  directly. It has to detach properly on three platforms, and it logs to a file
  because it has no terminal.
- A change to the shim still needs every session restarted. That's the reason to
  keep it small, and a reason to turn down features that would live in it.
- A restart drops the game for as long as `mcp.js` waits between attempts, five
  seconds today. A daemon that has just started holds calls for a little longer
  than that before it says the game isn't connected, so a newcomer's first call
  is slower when the game really isn't running.
- Sessions share one queue in the game, so a stuck call in one holds up the
  others. That comes from sharing a game at all, not from the daemon.
- If a program that isn't ours has the port, the shim can't get a daemon and
  exits with an error. Until now the MCP server kept running and explained the
  problem in its answers.

**Clients that still use the handshake aren't carried across a restart.** MCP
`2026-07-28` has none, so a new daemon can answer a client it has never seen. On
`2025-11-25` and older, the new daemon would reject a client whose `initialize`
went to the old one. The shim could remember the handshake and replay it, but
then it would have to understand that part of MCP. Instead it exits when the
daemon does, and the client has to start it again. Claude Code uses the newer
version. We haven't checked Claude Desktop.

We tried the parts that worried us in a throwaway spike, which isn't in the
repository: a daemon restarted under two live Claude Code sessions, with a tool
added, and two shims sharing a stub game. Both worked. The behaviour we depend on
becomes tests of the daemon and shim, which is where to check it.

## Alternatives considered

**The game dials every server.** Each server takes the first free port in a small
range, and `mcp.js` connects to all of them. Nothing is shared on the host, and
the game's queue already keeps the calls apart. But the range limits how many
sessions there can be, the game keeps dialling ports where nothing listens, and
changing the server still means restarting every session.

**The first server leads and the others relay through it.** There's no background
process, but every server has to be able to do both jobs, and the leader's
session closing means a handover in the middle of whatever the others are doing.
It ends up as a daemon that dies at awkward moments.

**A daemon that speaks Streamable HTTP to the client.** 0002 turned this down as
a transport, and that still holds: the Claude Desktop extension wants stdio, and
over HTTP nothing would start the daemon.

**A daemon installed as a system service.** It would always be there, but it's a
different installation on each platform, for players who can't program, to keep
something running that's only needed while a client is open.
