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
    script?: string;
    script_ends?: boolean;
    log_contains?: string;
    stalled_minutes?: number;
    faction?: string;
    company?: string;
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
        const minutes = Number(args.max_minutes ?? DEFAULT_MINUTES);
        const seconds = Math.min(Math.max(minutes, 0), MAX_MINUTES) * 60;
        const until = args as Conditions;
        const aboutHost =
            until.money_above !== undefined
            || until.security_below !== undefined;
        const aboutScript =
            until.script_ends === true
            || until.log_contains !== undefined
            || until.stalled_minutes !== undefined;
        if (aboutScript !== (until.script !== undefined)) {
            throw new Error(
                '`script` goes with `script_ends`, `log_contains` or `stalled_minutes`, and they need it.',
            );
        }
        if (aboutHost ? until.host === undefined : until.host && !aboutScript) {
            throw new Error(
                '`host` goes with `money_above`, `security_below` or `script`, and the first two need it.',
            );
        }
        if ((until.stalled_minutes ?? 0) * 60 >= seconds && aboutScript) {
            throw new Error(
                '`stalled_minutes` has to be less than `max_minutes`, or the time runs out first.',
            );
        }
        const aboutReputation =
            until.faction !== undefined || until.company !== undefined;
        if (
            aboutReputation !== (until.reputation_above !== undefined)
            || (until.faction !== undefined && until.company !== undefined)
        ) {
            throw new Error(
                '`reputation_above` goes together with `faction` or `company`, one at a time.',
            );
        }
        if (
            !aboutHost
            && !aboutScript
            && !aboutReputation
            && until.cash_above === undefined
            && until.hacking_above === undefined
            && until.pid_ends === undefined
        ) {
            throw new Error('There is nothing to wait for. Give a condition.');
        }

        try {
            const { value } = await runner(
                'mcp/wait_until.js',
                waitFor(until, seconds),
                { extraMs: seconds * 1000, signal },
            );
            return value;
        } catch (thrown) {
            throw aboutReputation ? new Error(explain(thrown)) : thrown;
        }
    };
}

/**
 * What goes before the loop, and into it, to wait for something about a script.
 * A log belongs to one copy, so we follow the one that's there at the start.
 */
const SCRIPT = [
    `
const file = until.script.replace(/^\\/+/, '');
const where = host ?? 'home';
const copies = () => ns.ps(where).filter((one) => one.filename === file).map((one) => one.pid);
const aboutLog = until.log_contains !== undefined || until.stalled_minutes !== undefined;
const atStart = copies();
const past = ns.getRecentScripts().filter((one) => one.filename === file && one.server === where);
if (atStart.length === 0 && past.length === 0) {
    throw new Error(file + " isn't running on " + where + '. It may have ended a while ago.');
}
if (aboutLog && atStart.length > 1) {
    throw new Error('There are ' + atStart.length + ' copies of ' + file + ' on ' + where + ', so it is unclear whose log you mean. Their pids: ' + atStart.slice(0, 10).join(', '));
}
const followed = atStart[0] ?? Math.max(...past.map((one) => one.pid));
// The game logs these itself, also while a script is stuck in a loop.
const news = (lines) => lines.filter((one) => !/^a?sleep: Sleeping for /.test(one));
let seen = [];
let last = '';
let changed = Date.now();
`,
    `
    const running = copies();
    // Before the log, which may get its last lines in between.
    const over = !running.includes(followed);
    const log = over
        ? (ns.getRecentScripts().find((one) => one.pid === followed)?.logs ?? []).map(String)
        : ns.getScriptLogs(followed);
    const lines = news(log);
    // The oldest lines fall out of a full log, and that isn't news.
    const known = seen.slice(Math.max(0, seen.length - lines.length));
    if (lines.join('\\n') !== known.join('\\n')) changed = Date.now();
    seen = lines;
    last = lines.at(-1) ?? last;
    const line = until.log_contains === undefined ? undefined : log.findLast((one) => one.includes(until.log_contains));
    now.log = line ?? (last || log.at(-1) || '');
    if (until.script_ends && running.length === 0) happened.push('script_ends');
    check('log_contains', () => line !== undefined);
    check('stalled_minutes', (minutes) => !over && Date.now() - changed >= minutes * 60_000);
    // Nothing more will come.
    if (aboutLog && over && happened.length === 0) happened.push('script_ended');`,
] as const;

/**
 * Look once a second until a condition is met or the time is up.
 *
 * @param until - What to wait for
 * @param seconds - How long to go on
 * @returns Code for the runner
 */
export function waitFor(until: Conditions, seconds: number): string {
    // Only what's asked for, because naming these functions costs RAM.
    const reputation =
        until.reputation_above === undefined
            ? ''
            : `
    now.reputation = Math.round(ns.singularity.${until.company === undefined ? 'getFactionRep(until.faction)' : 'getCompanyRep(until.company)'});
    check('reputation_above', (wanted) => now.reputation >= wanted);`;
    const [findScript, script] = until.script === undefined ? ['', ''] : SCRIPT;
    return `
const until = ${JSON.stringify(until)};
const { host, pid_ends: pid } = until;
// This throws for a server that isn't there.
if (host !== undefined) ns.hasRootAccess(host);
if (pid !== undefined && !ns.isRunning(pid) && !ns.getRecentScripts().some((script) => script.pid === pid)) {
    throw new Error('No script with pid ' + pid + ' is running. It may have ended a while ago.');
}
${findScript}const began = Date.now();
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
    check('pid_ends', () => !ns.isRunning(pid));${script}${reputation}
    const waited = (Date.now() - began) / 1000;
    if (happened.length > 0 || waited >= ${seconds}) {
        return { happened, waitedSeconds: Math.round(waited), now };
    }
    await ns.sleep(Math.min(1, Math.max(${seconds} - waited, 0.01)) * 1000);
}`;
}
