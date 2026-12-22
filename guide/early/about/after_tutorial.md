# Your first script

This is for someone who has never programmed.
Take it one step at a time, and check that each one worked before going on.

## 1. Make the file

Click **Terminal** in the menu on the left.
Type this and press Enter:

```
nano first.js
```

An editor opens, with a few lines already in it.

## 2. Put the script in

Select everything in the editor and delete it.
Then paste this:

```js
/** @param {NS} ns */
export async function main(ns) {
    ns.nuke("n00dles");
    while (true) {
        await ns.hack("n00dles");
    }
}
```

It breaks into a server called `n00dles`, and then steals a little of its money, over and over.

Click **Save**, then **Terminal**.
They're both buttons in the editor.

## 3. Start it

Type this and press Enter:

```
run first.js
```

The terminal says that it's running, with 1 thread.
To see what it's doing, type `tail first.js`.
A window opens with its log.

## What to expect

- Each try takes about 50 seconds at first, and more than half of them fail. That's normal.
- A try that works brings in a few hundred dollars. It isn't much, but it starts right away.
- Every try teaches you some hacking. As your level goes up, they get faster and fail less. After ten minutes most of them work.
- It keeps going while you do other things in the game.

Studying is the quickest way to a higher level.
Click **City**, then the "U" for Rothman University, and choose **Study Computer Science (free)**.
Level 10 takes about 3 minutes, and you can click **Do something else simultaneously** meanwhile.

## Quick money meanwhile

Click **City**, then **The Slums**, and choose **Shoplift**.
Each try takes 2 seconds and pays $15,000 if it works.
It repeats by itself until you stop it.
Only about 1 in 25 works at first, so expect a long row of failures, which cost nothing.
Every try trains dexterity and agility though, so it gets better quickly: after ten minutes about half of them work, and you've made around $1 million.
That's about what it costs to double your home computer's RAM, at **Alpha Enterprises** in the City.
You can't study at the same time, but your scripts keep running.

## What comes after

`n00dles` only has $70,000 at first, so this script runs dry in the end.
The next one also makes the server's money grow back.
It's in the [Beginner's guide](help/getting_started), as `early-hack-template.js`.

It fills the server up before it takes anything, so it earns nothing for a while.
That's about half an hour with 6 threads on one other server, and about 6 minutes with all seven servers you can break into from the start.
So run it on as many of them as you can.

Your home computer has 8GB of RAM, and about half of that is taken while an AI app is connected to the game.
`first.js` fits next to it.
Run anything bigger on another server, like `foodnstuff`.
