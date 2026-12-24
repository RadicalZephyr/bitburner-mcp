# Playtests

Two models play the game together. The player only has a web browser, and acts
like someone who can't program. The analyst only has our MCP server, and helps
in a chat. What the analyst has to ask, guess or get wrong shows which tools are
missing.

It can't show what confuses people. The player reads everything, knows how to
program, and never gets bored. That still takes a person.

```bash
npm install --prefix playtest
node playtest/run.mjs            # every scenario in scenarios.mjs
node playtest/run.mjs name ram   # or some of them
```

It needs Node 22, a release build of the server, the `claude` CLI and Chromium.
`BROWSER_COMMAND` says how to start Chromium if it isn't `chromium-browser`.
`PLAYER` and `ANALYST` choose other models.

**It costs money**: about $1 for a problem that takes a while. `BUDGET` is the
most one scenario may cost, 0.8 dollars if you don't set it. It can go over by
one message and the interview at the end.

## Starting from a save

```bash
node playtest/run.mjs later:../saves/some.json.gz
```

The file is an export from the game, and any scenario can start from one. The playtest only reads it, and loads a copy
where nothing is running and nothing starts by itself (`saves.mjs`). Otherwise
the `mcp.js` in it would connect to the daemon of whoever plays that save, and
take the place of their real game. The browser can't reach the usual ports
either.

## A less clever player

Haiku reads carefully and types what it's told, which isn't what every beginner
does. With `BEGINNER`, a small model on your own computer decides what to do and
what to write, and Haiku only clicks and types that, mistakes included. The
model comes from [Ollama](https://ollama.com), here in a container with an
NVIDIA card:

```bash
podman run -d --rm --name playtest-ollama --device nvidia.com/gpu=all \
    --security-opt label=disable -p 127.0.0.1:12990:11434 \
    -v playtest-ollama:/root/.ollama docker.io/ollama/ollama
podman exec playtest-ollama ollama pull llama3.1:8b
BEGINNER=llama3.1:8b node playtest/run.mjs name
podman stop playtest-ollama
```

`ANALYST=fixed` tries out a player with messages that are always the same, for
`name` and `ram`. It only costs the clicking, so do it first with a new model.
With Gemma 3 4B, the player never typed anything, and the playtest said nothing
about our tools.

`beginner.jsonl` in the results has what it decided and saw. `OLLAMA` is the
address, if yours is somewhere else.

## Checking `screen`

`node playtest/screen.mjs` starts a game, goes through some of its pages, and
checks what the `screen` tool says about each. It doesn't use a model, so it
costs nothing. Run it after changing the tool, and when the game has a new
version, because the tool depends on how the page is built.

## Checking a frozen game

`node playtest/frozen.mjs` starts scripts that freeze the game, for good and for a
while, and checks what we say and that the way back works. It doesn't use a
model.

## Checking factions

`node playtest/factions.mjs` checks the `factions` tool and waiting for
reputation, without a model. It needs a save from BitNode 4. With a second one
from outside it and without Source-File 4, it also checks what the tools say
there:

```bash
node playtest/factions.mjs BITNODE-4.json.gz OTHER.json.gz
```

## Checking `install`

`node playtest/install.mjs` buys an augmentation, says no and then yes to the
question, and checks that everything comes back. It needs a save from BitNode 4
with money for a level of NeuroFlux Governor, and doesn't use a model:

```bash
node playtest/install.mjs BITNODE-4.json.gz
```

## Checking the bridge

`node playtest/bridge.mjs` checks what's left on the page when the game stops
`mcp.js`, without a model. With a save from before an install, and one from
right before a BitNode ends, it checks those too:

```bash
node playtest/bridge.mjs INSTALL.json.gz END.json.gz
```

## How it works

Each scenario starts a new game with something planted in it, so we know what
the answer should be. The conversations, a picture of the game at the end, and
an interview with the analyst land in `playtest/results/`, which isn't
committed.
