import type { Tool } from '../connection.ts';
import type { Runner } from '../runner.ts';
import { explain } from './factions.ts';

const DEFAULT_MINUTES = 10;
/** `may_take_seconds` in `tools.json` has to be the same. */
const MAX_MINUTES = 25;

/** What to wait for. Any one of them is enough. */
export interface Conditions {
    cash_above?: number;
    hacking_above?: number;
    host?: string;
    money_above?: number;
    security_below?: number;
    pid_ends?: number;
    faction?: string;
    reputation_above?: number;
}

/**
 * Make the tool that answers once something has happened. A client that moves
 * slow calls to the background wakes the model up with the answer.
 *
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createWaitUntil(runner: Runner): Tool {
    return async (args, signal) => {
        const until = args as Conditions;
        const aboutHost =
            until.money_above !== undefined
            || until.security_below !== undefined;
        if (aboutHost !== (until.host !== undefined)) {
            throw new Error(
                '`host` goes with `money_above` or `security_below`, and they need it.',
            );
        }
        const aboutFaction = until.faction !== undefined;
        if (aboutFaction !== (until.reputation_above !== undefined)) {
            throw new Error('`faction` and `reputation_above` go together.');
        }
        if (
            !aboutHost
            && !aboutFaction
            && until.cash_above === undefined
            && until.hacking_above === undefined
            && until.pid_ends === undefined
        ) {
            throw new Error('There is nothing to wait for. Give a condition.');
        }

        const minutes = Number(args.max_minutes ?? DEFAULT_MINUTES);
        const seconds = Math.min(Math.max(minutes, 0), MAX_MINUTES) * 60;
        try {
            const { value } = await runner(
                'mcp/wait_until.js',
                waitFor(until, seconds),
                { extraMs: seconds * 1000, signal },
            );
            return value;
        } catch (thrown) {
            throw aboutFaction ? new Error(explain(thrown)) : thrown;
        }
    };
}

/**
 * Look once a second until a condition is met or the time is up.
 *
 * @param until - What to wait for
 * @param seconds - How long to go on
 * @returns Code for the runner
 */
export function waitFor(until: Conditions, seconds: number): string {
    // Only if it's asked for, because naming that function costs a lot.
    const reputation =
        until.faction === undefined
            ? ''
            : `
    now.reputation = Math.round(ns.singularity.getFactionRep(until.faction));
    check('reputation_above', (wanted) => now.reputation >= wanted);`;
    return `
const until = ${JSON.stringify(until)};
const { host, pid_ends: pid } = until;
// This throws for a server that isn't there.
if (host !== undefined) ns.hasRootAccess(host);
if (pid !== undefined && !ns.isRunning(pid) && !ns.getRecentScripts().some((script) => script.pid === pid)) {
    throw new Error('No script with pid ' + pid + ' is running. It may have ended a while ago.');
}
const began = Date.now();
for (;;) {
    const now = {};
    const happened = [];
    const check = (name, met) => {
        if (until[name] !== undefined && met(until[name])) happened.push(name);
    };
    now.cash = Math.round(ns.getServerMoneyAvailable('home'));
    now.hacking = ns.getHackingLevel();
    check('cash_above', (wanted) => now.cash >= wanted);
    check('hacking_above', (wanted) => now.hacking >= wanted);
    if (until.money_above !== undefined) {
        now.money = Math.round(ns.getServerMoneyAvailable(host));
        check('money_above', (wanted) => now.money >= wanted);
    }
    if (until.security_below !== undefined) {
        now.security = Number(ns.getServerSecurityLevel(host).toFixed(2));
        check('security_below', (wanted) => now.security <= wanted);
    }
    check('pid_ends', () => !ns.isRunning(pid));${reputation}
    const waited = (Date.now() - began) / 1000;
    if (happened.length > 0 || waited >= ${seconds}) {
        return { happened, waitedSeconds: Math.round(waited), now };
    }
    await ns.sleep(Math.min(1, Math.max(${seconds} - waited, 0.01)) * 1000);
}`;
}
