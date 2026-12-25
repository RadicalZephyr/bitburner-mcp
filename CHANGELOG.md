# Changelog

What changed for people who use this, newest first.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
New players read this too, so it doesn't name what comes later in the game.

## [Unreleased]

### Changed

- The AI looks up script functions for the version of Bitburner that you play. In
  the browser that includes what's new in 3.0.2, which Steam doesn't have yet.
- When your game doesn't respond, the AI first asks if you've just come back to it
  after a long time. The game can need some minutes to catch up then, so you don't
  have to restart it.

## [0.1.0-rc.5] - 2026-12-23

### Added

- The AI notices when a script has frozen your game, instead of waiting for it. It
  can tell whether the game is only slow or probably stuck. If it's stuck, it tells
  you how to restart without your scripts, and helps you fix the script before you
  start it again.
- Before the AI starts a script, it's checked for loops that would freeze your game.
  If you're sure that a loop is fine, put `// @ignore-infinite` in the line above it.

## [0.1.0-rc.4] - 2026-12-22

### Added

- For experienced players, `factions` shows how you stand with them and what they
  sell, and `wait_until` can wait for reputation. The AI can tell from your save
  whether that's you, so you don't need an option for it.
- `wait_until` can wait for a script by its name: until it ends, until its log says
  something, or until nothing new comes into its log, so the AI notices when a
  script is stuck.
- For experienced players, `install` installs augmentations and comes back
  afterwards. The game asks you every time, unless you turn that off with
  `--ask-before-install false` or in the settings of the Claude Desktop extension.
- `servers` says how long hacking, growing and weakening a server take right now,
  so the AI can tell you why your script seems to do nothing.

### Changed

- The guide has the docs of Bitburner 3.0.2, with better help for a frozen game.
- `bitburner-mcp restart` no longer cuts off a call that can change your game, and
  no longer waits for calls that only watch it.

## [0.1.0-rc.3] - 2026-12-22

### Added

- The AI can see what's on your screen in the game: the open page, boxes, the
  terminal, the script editor and log windows (`screen`). It only sees what you
  see.
- When the game stops the connection, as the tutorial and installing
  augmentations do, the AI can still see your screen and tell you what to do.
  If you stop it yourself, it stays off.
- After an install, the game asks once whether the connection may start itself
  again next time.
- `script_log` takes the names of scripts, and reads several at once.
- `stop_script` stops a script, and can wait for another one to finish first. Like
  running scripts, it needs your permission.
- `servers` says how much of your home computer's RAM is free, and how much the
  connection uses.
- The downloads for other apps are also [Agent Plugins](https://agent-plugins.org).
- `--version` shows which build you have.

### Changed

- `servers` shows more than five copies of a script as one row.
- When a tool needs your permission, the AI is told more clearly to announce the
  question before it appears in the game.
- After an interruption, tools that only read or watch can be started again
  without asking you.

### Fixed

- The AI finds out why a script crashed, also when the script turned off its log.
- On Windows, updating the extension failed with `EPERM: operation not
  permitted` while the old version was running. For the update to this version
  you still have to turn the extension off first.
- `servers` failed when your home computer had almost no RAM left.
- When you changed how you want to be helped, the AI sometimes didn't save it.

## [0.1.0-rc.2] - 2026-12-22

### Added

- The program on its own for each system, for apps other than Claude Desktop.
- Help for what to do after the game's tutorial.

### Changed

- New players go through the game's own tutorial before they connect. The AI
  helps when they get stuck, instead of teaching the same things.
- When you change a script, the AI shows you the whole new version, so that no
  line gets pasted in twice.
- The instructions install the extension from Claude Desktop's settings, because
  double-clicking it doesn't always work.

### Fixed

- After an update, new chats could keep using the old version.
- A request made just as the server restarted could be lost.

## [0.1.0-rc.1] - 2026-12-22

The first release candidate.

### Added

- An extension for Claude Desktop on Windows and Linux.
- The AI reads your game: you, the servers, your files and your scripts' logs. It
  can also watch how your money changes, or wait for something to happen.
- The AI answers from the game's own documentation and its reference for scripts,
  and sticks to what you need so far.
- It asks how much you've programmed and how you want to be helped, and remembers
  the answer.
- It only reads until you say otherwise. The game itself asks you before the AI
  may save or run scripts for the first time.
- For people who write scripts on their own computer: `--scripts` and `--sync`
  copy a folder into the game.
- The script in the game updates itself.

[Unreleased]: https://github.com/RadicalZephyr/bitburner-mcp/compare/v0.1.0-rc.5...HEAD
[0.1.0-rc.5]: https://github.com/RadicalZephyr/bitburner-mcp/compare/v0.1.0-rc.4...v0.1.0-rc.5
[0.1.0-rc.4]: https://github.com/RadicalZephyr/bitburner-mcp/compare/v0.1.0-rc.3...v0.1.0-rc.4
[0.1.0-rc.3]: https://github.com/RadicalZephyr/bitburner-mcp/compare/v0.1.0-rc.2...v0.1.0-rc.3
[0.1.0-rc.2]: https://github.com/RadicalZephyr/bitburner-mcp/compare/v0.1.0-rc.1...v0.1.0-rc.2
[0.1.0-rc.1]: https://github.com/RadicalZephyr/bitburner-mcp/releases/tag/v0.1.0-rc.1
