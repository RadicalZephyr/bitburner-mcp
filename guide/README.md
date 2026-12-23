# The guide

What `read_guide` serves. It's built into the MCP server, so it works while the
game is closed.

- `early/` is for everyone. Everything in it has to be safe for someone who has
  just started: no names from later in the game, and no hint that there's
  anything to give away.
- `late/` is only for sessions started with `--late-game`. For anyone else these
  pages don't exist, and asking for one gets the same answer as a typo.

All of it is copied from the game's own docs, except `early/about/`, which is
ours. `VERSION` says which release. It can be ahead of the Steam version, so look
at what a refresh changes: nothing in it may need a newer game than people have. To refresh it, check out the release in
`../bitburner-src` and run this from the root:

```bash
python3 guide/refresh.py ../bitburner-src
```

It cuts the lines in the early pages that look ahead. The tests in
`mcp-server/tests/guide.rs` fail if one gets through.

The game's docs are under the game's licence, in `LICENSE`: Apache 2.0 with the
Commons Clause, so nothing that includes them may be sold.
