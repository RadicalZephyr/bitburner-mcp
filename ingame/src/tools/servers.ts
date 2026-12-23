import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import type { Name, OnDemand } from '../on_demand.ts';
import type { Queue } from '../queue.ts';
import { NotStarted, type Runner } from '../runner.ts';

/** Some code that looks at servers, and the `ns` functions it uses. */
export interface Look {
    code: string;
    names: Name[];
}

/**
 * Make the tool that looks at servers: the ones it's asked for in detail, all
 * of them in a table, or what's running on them added up.
 *
 * A script of its own gives its RAM back, so that's best once `mcp.js` has paid
 * for starting scripts. Until then it's cheaper to look from here, and a new
 * player's home may not have room for anything else. The code below is text
 * either way, or the game would charge `mcp.js` for every function in it.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param runner - Runs code as a script
 * @param onDemand - The `ns` functions that cost extra
 * @returns The tool
 */
export function createServers(
    ns: NS,
    queue: Queue,
    runner: Runner,
    onDemand: OnDemand,
): Tool {
    async function apart({ code }: Look): Promise<unknown> {
        const { value } = await runner('mcp/servers.js', APART + code);
        return value;
    }

    function fromHere({ code, names }: Look): Promise<unknown> {
        return queue(() => {
            try {
                onDemand.claim(...names);
            } catch (thrown) {
                throw new Error(
                    `${(thrown as Error).message} What's running there leaves too little. The player can type \`free\` and \`ps\` in the terminal to see it, and stop a script with \`kill\`.`,
                );
            }
            // Nothing to leave out: we're on home for good.
            return new Function('ns', 'self', code)(ns, { ram: 0, pid: 0 });
        });
    }

    /** What's left on home, and how much of it we're using ourselves. */
    async function withOurShare(rows: unknown): Promise<unknown> {
        const home = (rows as Home[]).find(({ host }) => host === 'home');
        if (home?.maxRam === undefined || home.usedRam === undefined) {
            return rows;
        }
        const round = (gb: number) => Math.round(gb * 100) / 100;
        home.freeRam = round(home.maxRam - home.usedRam);
        home.usedByMcp = round(await queue(() => ns.ramOverride()));
        return rows;
    }

    /**
     * @param want - What to look at
     * @param less - What to look at when there's too little RAM for that
     */
    async function look(want: Look, less?: Look): Promise<unknown> {
        try {
            if (onDemand.has('run')) return await apart(want);
        } catch (thrown) {
            if (!(thrown instanceof NotStarted)) throw thrown;
        }
        const tight =
            less !== undefined
            && !(await queue(() => onDemand.fits(...want.names)));
        return fromHere(tight ? less : want);
    }

    return async ({ hosts, summary }) => {
        const asked = (hosts ?? []) as string[];
        if (summary === true) return look(totalsOf(asked));
        if (asked.length === 0) return look(SURVEY);
        return withOurShare(await look(detailsOf(asked), runningOn(asked)));
    };
}

/** The part of a row that says how much RAM home has. */
interface Home {
    host: string;
    maxRam?: number;
    usedRam?: number;
    freeRam?: number;
    usedByMcp?: number;
}

/** What a script of its own has to leave out of what it sees. */
export const APART = 'const self = { ram: ns.ramOverride(), pid: ns.pid };';

/** Not every kind of server has everything we ask for. */
const ASK = `
const ask = (question) => {
    try {
        return question();
    } catch {
        return null;
    }
};`;

/** The most rows of scripts to return. */
const MAX_ROWS = 50;

/** How many copies of a script to list one by one. */
const MAX_COPIES = 5;

/**
 * What's running on a server. Some scripts start thousands of others, and those
 * become one row for each script and first argument, without their pids. What
 * there's little of comes first, because that's what starts the rest.
 */
const LIST = `
const list = (host) => {
    const groups = new Map();
    for (const { pid, filename, args, threads } of ns.ps(host)) {
        if (pid === self.pid) continue;
        const key = JSON.stringify([filename, args[0] ?? null]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ pid, filename, args, threads });
    }
    const rows = [...groups.values()]
        .sort((a, b) => a.length - b.length)
        .flatMap((copies) => copies.length <= ${MAX_COPIES} ? copies : [{
            filename: copies[0].filename,
            firstArg: copies[0].args[0] ?? null,
            copies: copies.length,
            threads: copies.reduce((sum, { threads }) => sum + threads, 0),
        }]);
    const left = rows.length - ${MAX_ROWS};
    return {
        scripts: rows.slice(0, ${MAX_ROWS}),
        ...(left > 0 ? { scriptRowsLeftOut: left } : {}),
    };
};`;

/**
 * Everything that changes about some servers. A script of ours leaves itself out.
 *
 * @param hosts - The servers' names
 * @returns How to look
 */
export function detailsOf(hosts: string[]): Look {
    const code = `${ASK}${LIST}
const round = (number) => Math.round(number * 100) / 100;
const seconds = (ms) => Math.round(ms / 100) / 10;
// How long each takes as things are now. Without money there's nothing to hack.
const times = (host) => ask(() => ns.getServerMaxMoney(host)) > 0 ? {
    hackSeconds: ask(() => seconds(ns.getHackTime(host))),
    growSeconds: ask(() => seconds(ns.getGrowTime(host))),
    weakenSeconds: ask(() => seconds(ns.getWeakenTime(host))),
} : {};
return ${JSON.stringify(hosts)}.map((host) => {
    try {
        const ours = host === 'home' ? self.ram : 0;
        return {
            host,
            root: ns.hasRootAccess(host),
            money: ask(() => Math.round(ns.getServerMoneyAvailable(host))),
            maxMoney: ask(() => ns.getServerMaxMoney(host)),
            security: ask(() => round(ns.getServerSecurityLevel(host))),
            minSecurity: ask(() => ns.getServerMinSecurityLevel(host)),
            ...times(host),
            usedRam: round(ns.getServerUsedRam(host) - ours),
            maxRam: ns.getServerMaxRam(host),
            ...list(host),
        };
    } catch (thrown) {
        if (thrown?.name === 'ScriptDeath') throw thrown;
        // The game's errors are paragraphs, with the reason in the second.
        return { host, error: String(thrown).split('\\n\\n')[1] ?? String(thrown) };
    }
});`;
    return {
        code,
        names: [
            'hasRootAccess',
            'getServerMoneyAvailable',
            'getServerMaxMoney',
            'getServerSecurityLevel',
            'getServerMinSecurityLevel',
            'getHackTime',
            'getGrowTime',
            'getWeakenTime',
            'getServerUsedRam',
            'getServerMaxRam',
            'ps',
        ],
    };
}

/**
 * Only the RAM of some servers and what's running there, for when there's no
 * RAM to look at the rest.
 *
 * @param hosts - The servers' names
 * @returns How to look
 */
export function runningOn(hosts: string[]): Look {
    const code = `${LIST}
return ${JSON.stringify(hosts)}.map((host) => {
    try {
        return {
            host,
            root: ns.hasRootAccess(host),
            usedRam: Math.round(ns.getServerUsedRam(host) * 100) / 100,
            maxRam: ns.getServerMaxRam(host),
            ...list(host),
            leftOut: 'Home has no free RAM left for looking at money, security and times.',
        };
    } catch (thrown) {
        if (thrown?.name === 'ScriptDeath') throw thrown;
        return { host, error: String(thrown).split('\\n\\n')[1] ?? String(thrown) };
    }
});`;
    return {
        code,
        names: ['hasRootAccess', 'getServerUsedRam', 'getServerMaxRam', 'ps'],
    };
}

/**
 * What stays the same about every server we can reach, easiest first. It's a
 * table, because there are about 70 and the names would be most of the text.
 */
export const SURVEY: Look = {
    names: [
        'scan',
        'hasRootAccess',
        'getServerRequiredHackingLevel',
        'getServerNumPortsRequired',
        'getServerMaxRam',
        'getServerMaxMoney',
        'getServerMinSecurityLevel',
        'getServerGrowth',
    ],
    code: `${ASK}
const from = new Map([['home', null]]);
for (const [host] of from) {
    for (const next of ns.scan(host)) {
        if (!from.has(next)) from.set(next, host);
    }
}
const rows = [...from].map(([host, before]) => [
    host,
    before,
    ask(() => ns.hasRootAccess(host)),
    ask(() => ns.getServerRequiredHackingLevel(host)),
    ask(() => ns.getServerNumPortsRequired(host)),
    ask(() => ns.getServerMaxRam(host)),
    ask(() => ns.getServerMaxMoney(host)),
    ask(() => ns.getServerMinSecurityLevel(host)),
    ask(() => ns.getServerGrowth(host)),
]);
rows.sort((a, b) => a[3] - b[3]);
return {
    columns: ['host', 'connectFrom', 'root', 'hackingLevel', 'portsNeeded', 'maxRam', 'maxMoney', 'minSecurity', 'growth'],
    rows,
};`,
};

/**
 * RAM and threads, added up over the servers with root access.
 *
 * @param hosts - The servers to count, or none for every one we can reach
 * @returns How to look
 */
export function totalsOf(hosts: string[]): Look {
    const all = `
const hosts = new Set(['home']);
for (const host of hosts) for (const next of ns.scan(host)) hosts.add(next);`;
    const some = `
const hosts = new Set(${JSON.stringify(hosts)});`;
    const code = `${hosts.length > 0 ? some : all}
let count = 0, maxRam = 0, usedRam = 0;
const totals = new Map();
for (const host of hosts) {
    if (!ns.hasRootAccess(host)) continue;
    count += 1;
    maxRam += ns.getServerMaxRam(host);
    usedRam += ns.getServerUsedRam(host) - (host === 'home' ? self.ram : 0);
    for (const { filename, args, threads } of ns.ps(host)) {
        if (filename.startsWith('mcp/')) continue;
        const key = JSON.stringify([filename, args[0] ?? null]);
        const total = totals.get(key) ?? { threads: 0, hosts: new Set() };
        total.threads += threads;
        total.hosts.add(host);
        totals.set(key, total);
    }
}
const rows = [...totals]
    .map(([key, { threads, hosts }]) => [...JSON.parse(key), threads, hosts.size])
    .sort((a, b) => b[2] - a[2]);
return {
    servers: count,
    maxRam,
    usedRam: Math.round(usedRam * 100) / 100,
    columns: ['script', 'firstArg', 'threads', 'onServers'],
    rows: rows.slice(0, ${MAX_ROWS}),
    rowsLeftOut: Math.max(rows.length - ${MAX_ROWS}, 0),
};`;
    return {
        code,
        names: [
            ...(hosts.length > 0 ? [] : (['scan'] as const)),
            'hasRootAccess',
            'getServerMaxRam',
            'getServerUsedRam',
            'ps',
        ],
    };
}
