Get help with Bitburner from your AI app. It sees where you are in the game, and gives you one step at a time.

**This is a release candidate**, so please [say what goes wrong](https://github.com/RadicalZephyr/bitburner-mcp/issues).

## Install

You need Bitburner, on [Steam](https://store.steampowered.com/app/1812820/Bitburner/) or [in your browser](https://bitburner-official.github.io/), and an AI app on the same computer that can use local MCP servers. Windows and Linux work.

1. Add this to your app:
   - **Claude Desktop:** download the `.mcpb` file below. Go to **Settings > Extensions > Advanced settings > Install Extension…** and choose it. Double-clicking it doesn't always work, and dropping it into a chat only uploads it.
   - **ChatGPT desktop:** download the archive for your system, and don't unpack it. Click **Plugins** in the menu on the left, then **Add** in the top right, then **Upload Plugin Archive**, and choose it. It doesn't take the `.mcpb` file.
   - **Any other app:** download the archive for your system, and unpack it somewhere it can stay. If your app installs plugins from a folder, choose the unpacked one. Otherwise add a local (STDIO) MCP server in its settings, with the full path to the `bitburner-mcp` program as the command, and `--may-ask` and `player` as its arguments. `OPTIONS.md` in the archive has the steps for some apps.
2. If you're new to Bitburner, follow the game's own tutorial first. Your AI app can help if you get stuck.
3. In a new chat, ask **"What should I do now in Bitburner?"** The answer tells you how to connect the game.

## Update

There are no automatic updates yet, so do this for each new version:

1. Download the new file for your app.
2. Put it in place of the old one:
   - **Claude Desktop:** install it the same way as the first time. If you're updating from 0.1.0-rc.2 or older on Windows, first turn the Bitburner extension off and wait a minute. Otherwise Windows can say `EPERM: operation not permitted`.
   - **ChatGPT desktop:** upload the new archive the same way as the first time. If the old version is still in your plugins, remove it.
   - **Any other app:** quit the app, wait a minute, and replace the old files with the new ones.
3. Start a new chat.

You don't have to do anything in the game. The script there updates itself, and your answers and permissions stay as they are.

## Good to know

It only reads your game until you say otherwise. The first time the AI wants to save or run a script, the game asks you.

The program isn't signed, so Windows may warn you about it.
