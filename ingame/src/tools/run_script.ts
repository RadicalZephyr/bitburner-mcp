import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { createHowItEnded, type HowItEnded } from '../ending.ts';
import { OURS, type Files } from '../files.ts';
import type { Queue } from '../queue.ts';
import type { Runner } from '../runner.ts';
import type { Scripts } from '../scripts.ts';
import { LINES, statusOf, type Status } from '../script_status.ts';

type Args = NS['args'];

/** A copy we stopped, and the end of its log. */
interface Stopped {
    pid: number;
    log: string[];
}

/** Where our steps go. They run one after the other, never together. */
const STEP = 'mcp/run_script.js';

const DEFAULT_WAIT = 2;
/** The runner stops a step at 25 seconds. */
const MAX_WAIT = 20;

/** How many lines to keep of the log of a copy we stop. */
const LAST_LINES = 10;

/**
 * Make the tool that starts a script on any server, after bringing its files
 * there and stopping the copies it replaces.
 *
 * Each step is a small script of its own. One that did it all would need 4.2GB,
 * which doesn't fit next to `mcp.js` on a new player's home.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param scripts - Starts and kills scripts
 * @param files - Looks at files on home
 * @param runner - Runs code as a script
 * @param howItEnded - Finds out why a script crashed
 * @returns The tool
 */
export function createRunScript(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    files: Files,
    runner: Runner,
    howItEnded: HowItEnded = createHowItEnded(),
): Tool {
    return async (given) => {
        const host = String(given.host ?? 'home');
        const threads = Number(given.threads ?? 1);
        const args = (given.args ?? []) as Args;
        const wait = Math.min(
            Math.max(Number(given.wait_seconds ?? DEFAULT_WAIT), 0),
            MAX_WAIT,
        );

        // Everything that can be wrong with the files comes before touching
        // anything that's running.
        const [path, others] = await queue(() => {
            const main = files.existing(given.path);
            const rest = ((given.also_copy ?? []) as string[]).map(
                files.existing,
            );
            if ([main, ...rest].some((file) => file.startsWith(OURS))) {
                throw new Error(`${OURS} is for the MCP server's own files.`);
            }
            files.ramOf(main);
            return [main, rest];
        });

        const before = await runner(STEP, prepare(host, path, others));
        const copies = before.value as number[];
        const replace = given.replace === true;
        const stopped: Stopped[] = [];
        if (replace) {
            await queue(() => {
                for (const pid of copies) {
                    // The game soon forgets it once it's stopped.
                    const log = ns.getScriptLogs(pid).slice(-LAST_LINES);
                    scripts.stop(pid);
                    stopped.push({ pid, log });
                }
            });
        }

        let pid: number;
        try {
            pid =
                host === 'home'
                    ? await queue(() => scripts.start(path, args, { threads }))
                    : await startOn(runner, host, path, threads, args);
        } catch (thrown) {
            const gone =
                stopped.length > 0
                    ? ` The old copy was already stopped, so ${path} isn't running on ${host} now.${lastLines(stopped)}`
                    : '';
            throw new Error(
                `${path} didn't start. ${(thrown as Error).message}${gone}`,
            );
        }

        const result = {
            pid,
            stopped,
            otherCopies: replace ? [] : copies,
        };
        try {
            const { value } = await runner(STEP, statusOf(pid, wait, LINES));
            const { running, log } = value as Status;
            const more = running ? {} : await howItEnded(pid, log);
            return { ...result, running, log, ...more };
        } catch (thrown) {
            // It did start, and that mustn't get lost.
            const problem = (thrown as Error).message;
            return { ...result, watching: `It started, but: ${problem}` };
        }
    };
}

/** The old logs as part of an error, where they'd otherwise be lost. */
function lastLines(stopped: Stopped[]): string {
    return stopped
        .filter(({ log }) => log.length > 0)
        .map(
            ({ pid, log }) =>
                `\n\nThe end of its log (pid ${pid}):\n${log.join('\n')}`,
        )
        .join('');
}

/** Copy the files over, and find the copies that are running. */
export function prepare(host: string, path: string, others: string[]): string {
    const names = JSON.stringify([path, ...others]);
    const to = JSON.stringify(host);
    const copy = `
if (!ns.scp(${names}, ${to}, 'home')) {
    throw new Error('The files could not be copied to ' + ${to} + '. ' + (ns.getScriptLogs().at(-1) ?? ''));
}`;
    return `
ns.enableLog('ALL');
ns.clearLog();${host === 'home' ? '' : copy}
return ns.ps(${to})
    .filter(({ filename }) => filename === ${JSON.stringify(path)})
    .map(({ pid }) => pid);`;
}

async function startOn(
    runner: Runner,
    host: string,
    path: string,
    threads: number,
    args: Args,
): Promise<number> {
    const { value, logs } = await runner(
        STEP,
        start(host, path, threads, args),
    );
    if (value === 0) throw new Error(logs.at(-1) ?? 'No reason given.');
    return value as number;
}

/** Start it on another server. */
export function start(
    host: string,
    path: string,
    threads: number,
    args: Args,
): string {
    const call = [path, host, threads, ...args]
        .map((value) => JSON.stringify(value))
        .join(', ');
    return `
ns.enableLog('ALL');
ns.clearLog();
return ns.exec(${call});`;
}
