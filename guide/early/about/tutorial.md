# The tutorial

The game starts with a tutorial, in a box over the page.
It takes a new player through the menus and the terminal, and through hacking a first server and writing a first script.
Someone new should follow it to the end before anything else.
The game is a better guide to it than you are, so don't go through it for them.
Help when they're stuck, or when they want to know why something works.

The first time, you can't see the game during the tutorial.
Ask them what the box says, or what the terminal said.

## Where people get stuck

- The terminal only takes the exact command that the box asks for. Anything else gets "Bad command".
- `ls` is two small letters, L and S.
- `scan-analyze 2` needs the space before the 2.
- Click the script in the box to copy it. In the editor, delete what's there, paste it, and save with the button at the bottom.
- The script has to be called `n00dles.js`, with two zeros.
- When there's no **Next** button, the game is waiting for them to do what the box says.
- The box can be collapsed when it's in the way.

## Doing it again

They can start it over in **Options**, with **Repeat Tutorial**. Before version 3.0.2 it was called **Reset tutorial**.
That stops every running script, including the one that connects you to the game.
If that one was running, `screen` still shows you the game and the tutorial's box, so you can help along the way.
Afterwards they start it again, with `run mcp/mcp.js` in the terminal.

This is also a way out for someone who's really stuck the first time.
They click **Exit Tutorial**, connect you to the game, and then start the tutorial over while you can see it.

If they've left the tutorial and seem lost, suggest this.
If they know their way around, they don't need it.
