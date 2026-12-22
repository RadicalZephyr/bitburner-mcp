import type { Tool } from '../connection.ts';
import type { Runner } from '../runner.ts';

const DEFAULT_SECONDS = 60;
/** `may_take_seconds` in `tools.json` has to be the same. */
const MAX_SECONDS = 300;
const DEFAULT_EVERY = 10;

/** However short `every` is, the table stays readable. */
const MAX_SAMPLES = 60;

/**
 * Make the tool that watches money and servers for a while.
 *
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createWatch(runner: Runner): Tool {
    return async (args, signal) => {
        const hosts = (args.hosts ?? []) as string[];
        const asked = Number(args.seconds ?? DEFAULT_SECONDS);
        const seconds = Math.min(Math.max(asked, 0), MAX_SECONDS);
        const every = Math.max(
            Number(args.every ?? DEFAULT_EVERY),
            seconds / MAX_SAMPLES,
        );
        const code = sample(hosts, seconds, every);
        const { value } = await runner('mcp/watch.js', code, {
            extraMs: seconds * 1000,
            signal,
        });
        return value;
    };
}

/**
 * Take samples, and say how much hacking XP was gained and where money came from
 * and went to in the meantime.
 *
 * The game lists every source there is, and some of their names give away what
 * comes later. A source that changed is one the player has already met, so
 * those are the only ones to return.
 *
 * @param hosts - The servers to look at
 * @param seconds - How long to go on
 * @param every - Seconds between samples
 * @returns Code for the runner
 */
export function sample(
    hosts: string[],
    seconds: number,
    every: number,
): string {
    return `
const hosts = ${JSON.stringify(hosts)};
// This throws for a server that isn't there, before we've waited for nothing.
for (const host of hosts) ns.hasRootAccess(host);
const round = (number, digits) => Number(number.toFixed(digits));
// Not every kind of server has these.
const ask = (question) => {
    try {
        return question();
    } catch (thrown) {
        if (thrown?.name === 'ScriptDeath') throw thrown;
        return null;
    }
};
const began = Date.now();
const passed = () => (Date.now() - began) / 1000;
const before = ns.getMoneySources().sinceStart;
const xpBefore = ns.getPlayer().exp.hacking;
const rows = [];
for (let at = 0; ; at = Math.min(at + ${every}, ${seconds})) {
    // Counted from the beginning, so that delays don't add up.
    await ns.sleep(Math.max(at - passed(), 0) * 1000);
    const { money, skills } = ns.getPlayer();
    rows.push([
        round(passed(), 1),
        Math.round(money),
        skills.hacking,
        ...hosts.flatMap((host) => [
            ask(() => Math.round(ns.getServerMoneyAvailable(host))),
            ask(() => round(ns.getServerSecurityLevel(host), 2)),
        ]),
    ]);
    if (at >= ${seconds}) break;
}
const after = ns.getMoneySources().sinceStart;
const xp = ns.getPlayer().exp.hacking - xpBefore;
const took = Math.max(passed(), 0.001);
const income = {};
for (const [source, amount] of Object.entries(after)) {
    const change = amount - (before[source] ?? 0);
    if (source === 'total' || change === 0) continue;
    income[source] = { total: Math.round(change), perSecond: Math.round(change / took) };
}
return {
    columns: ['second', 'cash', 'hacking', ...hosts.flatMap((host) => [host + ' money', host + ' security'])],
    rows,
    income,
    hackingXp: { total: Math.round(xp), perSecond: Math.round(xp / took) },
};`;
}
