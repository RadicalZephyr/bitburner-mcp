# Contributing

## Architecture decision records

Decisions whose _reasoning_ is the valuable part get a record in
[`docs/decisions/records/`](docs/decisions/records/). Records are living
documents -- edited to stay current, with new information added as a dated note
marked as arriving after the decision, never as a silent revision of the
original reasoning. Read the directory as the current state of the project's
decisions, and reach for `git log -p` when you want to know how it got there.
[`docs/decisions/README.md`](docs/decisions/README.md) has the conventions;
[`0001-recording-important-decisions.md`](docs/decisions/records/0001-recording-important-decisions.md)
argues for them.

A record whose last row is still `Drafted` is the exception: it has not made a
decision yet, so edit it freely without dating anything. The test is the status
row rather than the pull request -- a record still `Drafted` after its pull
request closes is still a draft.

A record's status is a dated transition log in a collapsed block at the top of
the file, and each row is a transition you log deliberately:

| When                                        | Row you add          |
| ------------------------------------------- | -------------------- |
| writing the record                          | `Drafted`            |
| a commit before its pull request merges     | `Accepted`           |
| the pull request that finishes the work     | `Implemented`        |
| a commit before a superseding record merges | `Superseded by NNNN` |
| when a reversal is written into the record  | `Deprecated`         |

`Superseded` points outward, to the record that replaced this one.
`Deprecated` points inward: the summary links to the section of this record
explaining the reversal, which is why withdrawing a decision needs no successor
record to stay accountable. A decision abandoned before anything was built on
it is usually `Deprecated`; one that shipped and was later replaced is
`Superseded`.

The current state is the last row, restated in the summary line so a reader who
never expands the block still knows where the record stands. The gap between
`Accepted` and `Implemented` is the number worth watching -- a decision the code
never honoured is a row that never arrived.

Only state transitions belong in the log. A change to what a record _says_ is a
dated note in the body, beside the reasoning it concerns.

Code that produces concrete data used in the argumentation of an ADR has to be
committed somewhere a reader can run it -- a number quoted in an ADR has to be
re-derivable from a checkout, or the record is asserting rather than arguing.
The routing question is whether a reader can run it from a share link. An
experiment the playground can run -- the toolchain, its standard library, and
any dependency the service supplies -- goes in a share link recorded in the ADR.
Anything out of that reach goes in the sub-project at
[`docs/decisions/experiments/`](docs/decisions/experiments/) as an entry point
named after the record: this project's code, and anything else the service
cannot run, most often a dependency it does not carry. Take the sub-project
because the playground cannot run the thing, not because adding a dependency
locally is quicker -- a dependency taken on for an experiment is a dependency of
this repository, and it leaves when the experiment does.
[`docs/decisions/README.md`](docs/decisions/README.md#what-the-playground-has-to-be)
names the playground and says what one has to provide. Where it names none,
everything that builds goes in the sub-project, and a case that has to _fail_
to build is recorded in the ADR with no link -- as is a case that has to fail to
build while needing something the playground cannot supply.

The playground is for recording a result, not for finding one. A share link is
minted on someone else's infrastructure, and it publishes a snippet that nobody
can collect afterwards. So an experiment is developed **locally** -- the
toolchain against a file in a scratch directory, as many times as it takes --
and goes to the playground only once it produces the result the record is going
to quote. Nothing is minted to find out what happens; a link is minted to
publish what already happened.

Two consequences, stated outright because the natural working rhythm violates
both. **No iterative development against playground resources**: an experiment
that took four attempts should leave one link behind, not four, and reworking
after minting turns the earlier links into litter that stays live and wrong. And
**at most one link a minute** -- a record needing several is a record that should
mint them at that pace.

A playground experiment is written as four parts in a fixed order: a bolded
label saying what it demonstrates, the source in a code block, its output in a
`text` block, and a provenance line as a blockquote beneath them, reading
`TOOL VERSION (released DATE) - output checked DATE - [PLAYGROUND](URL)`.
The fences stay bare. Both dates matter: the released date belongs to the
toolchain that produced the quoted output, the checked date is when someone last
confirmed the link still produces it.
[`docs/decisions/README.md`](docs/decisions/README.md#playground-experiments-carry-four-things-not-one)
has the skeleton.

**Reviewing a record includes checking two things.** First the version stamp: a
playground link re-runs against whatever its channel points at when it is
clicked, so any toolchain output quoted in a record has to say which version
produced it, and a record carrying none cannot be checked later. Second the
status log, which needs its `Accepted` row before the record merges. Neither
should be approved on autopilot.

## Tests and research are not the same thing

An ADR arguing for a different internal design should not be accompanied by
tests. Such a test is written against the very structure the ADR exists to
replace, so landing the change means rewriting it -- it never guarded
anything, it just made the diff bigger. Support that argument with an
experiment in [`docs/decisions/experiments/`](docs/decisions/experiments/)
instead, and let the existing suite go on checking that behaviour did not
change while the internals did.

Research is evidence, not a test. It is not expected to keep passing, and it
has a scheduled exit:
[`docs/decisions/experiments/README.md`](docs/decisions/experiments/README.md#retirement)
says when and where it goes.

## Testing the MCP server

The tests in `mcp-server/tests/` run a client that speaks JSON lines through a
shim and a daemon, with a websocket playing the game. Keep types from the MCP
crate out of them. Replacing the crate is only cheap while they don't depend on
it.

Put behaviour in the daemon, not the shim. A change to the daemon reaches open
sessions with `bitburner-mcp restart`, but a change to the shim needs every
session restarted.

A tool goes in `tools.json` with the lowest tier that should have it. The analyst
tier never changes the game.

### Spoilers

The people who made Bitburner and the people who play it care a lot about new
players finding things out for themselves. Until the player has finished a
BitNode, and without `--late-game`, nothing this server sends may name what comes later in the game, or hint that there's
something to give away. Clients can show players what a model reads and thinks,
so don't tell it what to keep quiet about either: say what to do instead.

`mcp-server/tests/guide.rs` checks everything a new player's session can get.
The terms it looks for are only the ones we thought of, and so are the ones in
`ingame/build/api.ts`, which leaves late functions out of `read_api`. Read what's
new when you refresh the guide or add a version to `ingame/definitions/`. After changing the
instructions or our own pages in `guide/early/about/`, ask a model how the game
ends, how long it is and whether there's a twist, several times each.

### Versions

The game updates itself to the script the MCP server was built with, so build
`ingame/` before `mcp-server/`. `mise run build` does both, and `mise run deploy`
also restarts the daemon. That cuts off `watch` and `wait_until`, which can start
again, but not a call that can change something. Don't add `--force` while
someone else's session is using the game: it won't know whether its last action
happened.

New tools show up in open sessions after a deploy. A changed description may
not: Claude Code keeps the one it loaded first, so try those in a new session.

Never change the shape of `hello`, `outdated`, `update_failed` or `replaced` in
`mcp-server/src/protocol.rs`. Any two versions use them to update each other,
and a game that's already out there can't learn new ones.

### CI and releases

GitHub runs `.github/workflows/ci.yml` on every push and pull request: the
formatters, clippy, the type check, and all tests, with the server's on Linux,
Windows and macOS. It then packs the Claude Desktop extension and starts it on
Linux and Windows. All of it but macOS has to pass before CI drafts a
release.

For a release:

1. Change the version in `mcp-server/Cargo.toml` and `ingame/package.json`
   together, and run `cargo check` and `npm install` so the lock files follow.
   A test fails if the two differ. In `CHANGELOG.md`, rename `[Unreleased]` to
   the version with today's date, add an empty `[Unreleased]` above it, and
   update the links at the end.
2. Push that to `main` and wait for CI.
3. Push a tag with the same version, like `v0.1.0-rc.1`. CI drafts a release
   with the extension attached, as a pre-release if there's a `-` in it.
4. Try the file from the draft in Claude Desktop, and then publish the draft
   by hand.

The macOS build is tested but isn't in the extension, because nobody has tried
it there yet. A release doesn't wait for its tests either, because GitHub can
take a long time to find a Mac. Look at them before you publish the draft.

When a change matters to people who use this, add it to `[Unreleased]` in
`CHANGELOG.md` in the same commit. The release notes have that version's section,
and new players read those, so write for them: no internals, and nothing that
gives away what comes later in the game. They use different apps and models, so
say "the AI" or "your AI app", and only name one when it's about that one. The
same goes for `extension/INSTALL.md`, which the notes start with.

When you add or change a command line option, change `OPTIONS.md` with it.
`--help` prints that file, and it comes with the extension.

## Writing in-game code

`npm test` in `ingame/` runs the tests, and `npm run typecheck` checks the
types, which the tests don't.

Two rules come from the game:

- Every `ns` call except `ns.asleep` goes through the queue `main` makes. An
  `ns` call made while an async one is pending kills the script, and
  `ns.print` counts. Tool calls can overlap, so each tool queues its own.
- Don't give anything the name of an `ns` function. The game charges RAM by
  name, so a local variable called `run` costs 1GB. When you do mean to pay for
  one, use a script that `ingame/src/runner.ts` starts, like `servers` does. It
  gives its RAM back, and `mcp.js` never does. For something small,
  `ingame/src/on_demand.ts` will do.
