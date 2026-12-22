import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { OURS, type Files } from '../files.ts';
import type { Queue } from '../queue.ts';
import type { Runner } from '../runner.ts';
import type { Scripts } from '../scripts.ts';

type Args = NS['args'];

/** Where our steps go. They run one after the other, never together. */
const STEP = 'mcp/run_script.js';

const DEFAULT_WAIT = 2;
/** The runner stops a step at 25 seconds. */
const MAX_WAIT = 20;

/** The most lines of a script's log to return: the last ones. */
const LINES = 50;

/**
 * Make the tool that starts a script on any server, after bringing its files
 * there and stopping the copies it replaces.
 *
 * Each step is a small script of its own. One that did it all would need 4.2GB,
 * which doesn't fit next to `mcp.js` on a new player's home.
 *
 * @param queue - The one queue for `ns` calls
 * @param scripts - Starts and kills scripts
 * @param files - Looks at files on home
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createRunScript(
    queue: Queue,
    scripts: Scripts,
    files: Files,
    runner: Runner,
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
        const stopped = given.replace === true ? copies : [];
        await queue(() => stopped.forEach((pid) => scripts.stop(pid)));

        let pid: number;
        try {
            pid =
                host === 'home'
                    ? await queue(() => scripts.start(path, args, { threads }))
                    : await startOn(runner, host, path, threads, args);
        } catch (thrown) {
            const gone =
                stopped.length > 0
                    ? ` The old copy was already stopped, so ${path} isn't running on ${host} now.`
                    : '';
            throw new Error(
                `${path} didn't start. ${(thrown as Error).message}${gone}`,
            );
        }

        const result = {
            pid,
            stopped,
            otherCopies: copies.filter((copy) => !stopped.includes(copy)),
        };
        try {
            const { value } = await runner(STEP, watch(pid, wait));
            return { ...result, ...(value as object) };
        } catch (thrown) {
            // It did start, and that mustn't get lost.
            const problem = (thrown as Error).message;
            return { ...result, watching: `It started, but: ${problem}` };
        }
    };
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

/** Wait for it to end, but not for long, and get its log either way. */
export function watch(pid: number, seconds: number): string {
    return `
const end = Date.now() + ${seconds * 1000};
let running;
while ((running = ns.isRunning(${pid})) && Date.now() < end) await ns.sleep(100);
const log = running
    ? ns.getScriptLogs(${pid})
    : (ns.getRecentScripts().find(({ pid }) => pid === ${pid})?.logs ?? []);
return { running, log: log.slice(-${LINES}) };`;
}
