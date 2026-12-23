# bitburner-mcp

An MCP server for Bitburner. Your AI app starts it, and talks to it over stdin
and stdout. Without any options it can read your game, but never change it.

    bitburner-mcp [OPTIONS]

## Options

### --tier TIER

What the model may do without asking. Each tier has everything the ones before
it do.

- `analyst` reads your game: money, skills, servers, files and logs. This is
  the default.
- `writer` also saves files in the game, but doesn't start anything.
- `player` also starts and stops scripts, and can run any code. Scripts can do
  anything you can, like spending your money.

### --may-ask TIER

What the model may do once you allow it, `writer` or `player`. It has to be
above `--tier`. The first time the model wants to do more than its tier, the
game asks you. If you say yes, that counts for that save from then on. To take
it back, type `rm mcp/permission.json` in the game's terminal.

### --scripts FOLDER

A folder on your computer with your scripts. The model can then copy files from
it into the game, if it may save files. It's the only folder the server reads
scripts from.

### --sync

Copies whatever changed in the `--scripts` folder into the game before each
call to the game. The folder always wins, so what you change in the game's own
editor gets lost. Nothing is ever deleted from the game. It needs `--scripts`,
and `writer` or `player` as the `--tier`.

### --late-game

Includes all of the game's docs, and what the tools can do later in the game. For
people who've played it before and start over. It also leaves out how to help a
beginner.

### --ask-before-install true|false

Whether the game asks you every time before the AI installs augmentations, which
costs you your money and your servers. It's `true` if you leave it out. With
`false`, the AI installs whenever it wants to, if it may start scripts. An AI that
may run any code could also install that way without asking.

### --version

Shows the version. A build that isn't a release also says which commit it is.

### --help

Shows this.

## Commands

- `bitburner-mcp restart` puts a new version to work in every open session. It
  cuts off sessions that are only waiting or watching, and they can start that
  again. If a session is changing something in the game, it waits up to 35
  seconds for that, and then refuses. With `--force` it cuts that off too.

## Environment variables

- `BITBURNER_MCP_BIND` is the address to listen on, `127.0.0.1:12526` if you
  don't set it. For a second game at the same time, give its AI app another
  port here, like `127.0.0.1:12527`. Then use the same one in that game:
  `run mcp/mcp.js ws://localhost:12527`.

## Setting it up in an app

**ChatGPT desktop:** click **Plugins** in the menu on the left, then **Add** in
the top right, then **Upload Plugin Archive**, and choose the archive. You don't
have to unpack it. This uses `--may-ask player`. For other options, unpack it and
add a server yourself: in Settings, under MCP servers, choose STDIO. The command
is the full path to the program. Then restart the app.

For the others, unpack the archive somewhere it can stay, because the app starts
the program from there.

**OpenCode:** run this, with the full path to the program:

    opencode mcp add bitburner --global -- /path/to/bitburner-mcp --may-ask player

**Apps that install plugins from a folder:** the unpacked folder is one, in the
Agent Plugins format.

**Others:** most apps that take MCP servers have a settings file like this one.
Use the full path to the program, and give each option and each value its own
quotes.

    {
      "mcpServers": {
        "bitburner": {
          "command": "/path/to/bitburner-mcp",
          "args": ["--may-ask", "player"]
        }
      }
    }

On Windows, write the path with two backslashes each time, like
`C:\\Games\\bitburner-mcp.exe`.

Then ask the model "What should I do now in Bitburner?" It tells you how to
connect the game.
