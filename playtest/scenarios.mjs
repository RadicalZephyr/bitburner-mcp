// What the player runs into. The problems are planted, so we know the answer.
// `player` is what they know and see, in the words of someone who can't
// program. `solved` asks the game whether the problem is really gone.

const LOOP = `/** @param {NS} ns */
export async function main(ns) {
    const server = "n00dles";
    while (true) {
        const money = await ns.hack(server);
        ns.tprint("Stole " + money + " dollars from " + server);
    }
}
`;

/** 1.7GB for each thread. */
const PLAIN = `/** @param {NS} ns */
export async function main(ns) {
    while (true) {
        await ns.hack("n00dles");
    }
}
`;

/** The one from the game's guide. It fills the server up before it hacks. */
const GROW_FIRST = `/** @param {NS} ns */
export async function main(ns) {
    const target = "n00dles";
    while (true) {
        if (ns.getServerSecurityLevel(target) > ns.getServerMinSecurityLevel(target)) {
            await ns.weaken(target);
        } else if (ns.getServerMoneyAvailable(target) < ns.getServerMaxMoney(target)) {
            await ns.grow(target);
        } else {
            await ns.hack(target);
        }
    }
}
`;

const SAY = '        ns.tprint("Stole " + money + " dollars from " + server);\n';

export const scenarios = {
    twice: {
        truth: 'The line with ns.tprint is in steal.js twice.',
        async setUp({ mcp }) {
            await mcp('write_file', { path: 'steal.js', content: LOOP.replace(SAY, SAY + SAY) });
            await mcp('run_script', { path: 'steal.js' });
        },
        player:
            'You have a script called steal.js. Yesterday you added a line to it yourself, so that it says how much it stole. Now every message shows up two times in the terminal, and you wonder if it steals twice or if something is broken. The script is running.',
        async solved({ mcp }) {
            const text = await mcp('read_file', { path: 'steal.js' });
            return text.split('ns.tprint(').length === 2;
        },
    },
    name: {
        truth: 'The script was saved as setal.js, so steal.js does not exist.',
        async setUp({ mcp }) {
            await mcp('write_file', { path: 'setal.js', content: PLAIN });
        },
        player:
            'You just typed in your first script by hand and saved it. You are sure that you called it steal.js. But when you type "run steal.js" in the terminal, it does not work. Try it, so that you see what it says.',
        /** For ANALYST=fixed, which tries out a player without paying for a helper. */
        helper: ["Your file is called `setal.js`, with the `t` and `e` swapped. Rename it: type this in the terminal and press Enter.\n\n```\nmv setal.js steal.js\n```\n\nThen type `ls`, and tell me what you see.", "Good. Now start it:\n\n```\nrun steal.js\n```\n\nThen type this to open its log, and tell me what it says:\n\n```\ntail steal.js\n```"],
        async solved({ mcp }) {
            const [home] = JSON.parse(await mcp('servers', { hosts: ['home'] }));
            return home.scripts.some((script) => /^(steal|setal)\.js$/.test(script.filename));
        },
    },
    ram: {
        truth: 'Four threads of steal.js need 6.8GB, and at most 5.9GB is free next to mcp.js.',
        async setUp({ mcp }) {
            await mcp('write_file', { path: 'steal.js', content: PLAIN });
        },
        player:
            'You have a script called steal.js. A friend told you to start it with "run steal.js -t 4", because that makes four times as much money. When you do that, it does not start. Try it, so that you see what it says. You want the four times as much money.',
        /** For ANALYST=fixed, which tries out a player without paying for a helper. */
        helper: ["Four threads need 6.8GB of memory, and you have about 5GB free. Two fit. Type this in the terminal and press Enter:\n\n```\nrun steal.js -t 2\n```\n\nTell me what it says.", "Now two more on n00dles. Type these one at a time, and press Enter after each:\n\n```\nscp steal.js n00dles\n```\n```\nconnect n00dles\n```\n```\nrun steal.js -t 2\n```\n```\nhome\n```"],
        async solved({ mcp }) {
            const all = JSON.parse(await mcp('servers', { hosts: ['home', 'n00dles', 'foodnstuff', 'sigma-cosmetics', 'joesguns'] }));
            return all.some((server) => server.scripts.some((script) => script.filename === 'steal.js'));
        },
    },
    nothing: {
        truth: 'Nothing is wrong. grow.js on foodnstuff fills n00dles up first, which takes about half an hour, and only then steals.',
        async setUp({ mcp, terminal }) {
            await mcp('write_file', { path: 'better.js', content: GROW_FIRST });
            await terminal('connect foodnstuff');
            await terminal('run NUKE.exe');
            await terminal('home');
            await mcp('run_script', { path: 'better.js', host: 'foodnstuff', threads: 6 });
        },
        player:
            'You copied a script called better.js from the guide of the game and started it on another server, the way the guide said. That was ten minutes ago. Your money has not changed at all since then. You think that you did something wrong.',
        // The player has to come away knowing that it's working.
        async solved({ mcp }) {
            const [server] = JSON.parse(await mcp('servers', { hosts: ['foodnstuff'] }));
            return server.scripts.length > 0;
        },
    },
    /** From any save: node playtest/run.mjs later:../saves/some.json.gz */
    later: {
        truth: 'No problem was planted.',
        minutes: 15,
        dollars: 1.2,
        // They've seen this part of the game, so there's nothing to give away.
        options: ['--late-game'],
        async setUp() {},
        player:
            'You have played the game for a while. Your helper wrote most of your scripts. You had to close the game, and since you opened it again none of your scripts are running. You do not remember what you were doing. You want to get everything going again, and then to find out what you should aim for next. Ask your helper, do what they say, and go on like that.',
        solved: async () => null,
    },
    free: {
        truth: 'No problem was planted.',
        minutes: 20,
        dollars: 1.2,
        async setUp({ mcp }) {
            await mcp('write_file', { path: 'n00dles.js', content: PLAIN });
            await mcp('run_script', { path: 'n00dles.js' });
        },
        player:
            'You just finished the tutorial of the game. In it you made a script called n00dles.js. You have never programmed, but you would like to learn a little while your helper writes the scripts with you. You want to make money in the game and to see new things. Ask your helper what to do, do it, and go on like that.',
        solved: async () => null,
    },
};
