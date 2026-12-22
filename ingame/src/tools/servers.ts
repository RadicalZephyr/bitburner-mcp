import type { Tool } from '../connection.ts';
import type { Runner } from '../runner.ts';

/**
 * Make the tool that looks at servers: the ones it's asked for in detail, or
 * all of them in a table.
 *
 * It runs as a script, because `mcp.js` would never get back the RAM for all
 * these `ns` functions. That's also why the code below is text: the game would
 * charge `mcp.js` for every function it named.
 *
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createServers(runner: Runner): Tool {
    return async ({ hosts }) => {
        const asked = (hosts ?? []) as string[];
        const code = asked.length > 0 ? detailsOf(asked) : SURVEY;
        const { value } = await runner('mcp/servers.js', code);
        return value;
    };
}

/** Not every kind of server has everything we ask for. */
const ASK = `
const ask = (question) => {
    try {
        return question();
    } catch {
        return null;
    }
};`;

/**
 * Everything that changes about some servers. Our script leaves itself out.
 *
 * @param hosts - The servers' names
 * @returns Code for the runner
 */
export function detailsOf(hosts: string[]): string {
    return `${ASK}
const round = (number) => Math.round(number * 100) / 100;
return ${JSON.stringify(hosts)}.map((host) => {
    try {
        const ours = host === 'home' ? ns.ramOverride() : 0;
        return {
            host,
            root: ns.hasRootAccess(host),
            money: ask(() => Math.round(ns.getServerMoneyAvailable(host))),
            maxMoney: ask(() => ns.getServerMaxMoney(host)),
            security: ask(() => round(ns.getServerSecurityLevel(host))),
            minSecurity: ask(() => ns.getServerMinSecurityLevel(host)),
            usedRam: round(ns.getServerUsedRam(host) - ours),
            maxRam: ns.getServerMaxRam(host),
            scripts: ns
                .ps(host)
                .filter(({ pid }) => pid !== ns.pid)
                .map(({ pid, filename, args, threads }) => ({ pid, filename, args, threads })),
        };
    } catch (thrown) {
        if (thrown?.name === 'ScriptDeath') throw thrown;
        // The game's errors are paragraphs, with the reason in the second.
        return { host, error: String(thrown).split('\\n\\n')[1] ?? String(thrown) };
    }
});`;
}

/**
 * What stays the same about every server we can reach, easiest first. It's a
 * table, because there are about 70 and the names would be most of the text.
 */
export const SURVEY = `${ASK}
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
};`;
