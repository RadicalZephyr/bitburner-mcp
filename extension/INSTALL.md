Ask Claude about your Bitburner game. It sees where you are, and gives you one step at a time.

**This is a release candidate**, so please [say what goes wrong](https://github.com/RadicalZephyr/bitburner-mcp/issues).

## Install

1. Get [Claude Desktop](https://claude.ai/download) and Bitburner, on [Steam](https://store.steampowered.com/app/1812820/Bitburner/) or [in your browser](https://bitburner-official.github.io/).
2. Download the `.mcpb` file below.
3. In Claude Desktop, go to **Settings > Extensions > Advanced settings > Install Extension…** and choose that file. Double-clicking it doesn't always work, and dropping it into a chat only uploads it.
4. If you're new to Bitburner, follow the game's own tutorial first. Claude can help if you get stuck.
5. In a new chat, ask **"What should I do now in Bitburner?"** Claude tells you how to connect the game.

## Update

There are no automatic updates yet, so do this for each new version:

1. Download the new `.mcpb` file.
2. In Claude Desktop, turn the Bitburner extension off in **Settings > Extensions**, and wait a minute. Otherwise Windows can say `EPERM: operation not permitted`, because the old version is still running.
3. Install the new file the same way as the first time, and make sure the extension is on.
4. Start a new chat.

You don't have to do anything in the game. The script there updates itself, and your answers and permissions stay as they are.

## Good to know

It only reads your game until you say otherwise. The first time Claude wants to save or run a script, the game asks you.

The program isn't signed, so Windows may warn you about it.

For other AI apps, get the archive for your system. It has the program and `OPTIONS.md`, which says how to set it up. To update, quit the app, wait a minute, and put the new files in place of the old ones.
