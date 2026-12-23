import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { createHowItEnded, type Ending, type HowItEnded } from '../ending.ts';
import type { OnDemand } from '../on_demand.ts';
import type { Queue } from '../queue.ts';
import type { Runner } from '../runner.ts';
import { LINES, statusOf, type Status } from '../script_status.ts';

/** What we say about a script that was asked for by its path. */
interface Named extends Status, Ending {
    path: string;
    pid?: number;
    args?: unknown[];
    leftOut?: string;
    /** How many are running, if it's more than the one this is about. */
    copies?: number;
}

const leftOut =
    'Home has no free RAM left for looking up scripts that have ended.';

/**
 * Make the tool that reads what scripts have printed.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param runner - Runs code as a script
 * @param onDemand - The `ns` functions that cost extra
 * @param howItEnded - Finds out why a script crashed
 * @returns The tool
 */
export function createScriptLog(
    ns: NS,
    queue: Queue,
    runner: Runner,
    onDemand: OnDemand,
    howItEnded: HowItEnded = createHowItEnded(),
): Tool {
    async function byPid(pid: number, lines: number): Promise<Status & Ending> {
        // This costs nothing, but only a running script has a log this way.
        const log = await queue(() => ns.getScriptLogs(pid));
        if (log.length > 0) return { running: true, log: log.slice(-lines) };

        // It ended, it hasn't printed anything, or it never was.
        const { value } = await runner(
            'mcp/script_log.js',
            statusOf(pid, 0, lines),
        );
        const status = value as Status;
        if (status.log === undefined) {
            throw new Error(
                `The game doesn't know a script with pid ${pid}. Of those that ended, it only remembers the last 50 or so, and none that were started as temporary.`,
            );
        }
        if (status.running) return status;
        return { ...status, ...(await howItEnded(pid, status.log)) };
    }

    async function byPath(
        paths: string[],
        host: string,
        lines: number,
    ): Promise<Named[]> {
        const found = await queue(() => {
            const all = onDemand.use('ps')(host);
            const isThere = (path: string) =>
                all.some(({ filename }) => filename === path);
            // Not from a script of our own, which a full home has no room for.
            const everyone = paths.every(isThere);
            const known = everyone || onDemand.fits('getRecentScripts');
            const ended =
                everyone || !known ? [] : onDemand.use('getRecentScripts')();
            return paths.map((path): Named => {
                const running = isThere(path);
                const copies = running
                    ? all.filter(({ filename }) => filename === path)
                    : ended.filter(
                          ({ filename, server }) =>
                              filename === path && server === host,
                      );
                const newest = copies.sort((a, b) => b.pid - a.pid)[0];
                if (newest === undefined) {
                    return known
                        ? { path, running }
                        : { path, running, leftOut };
                }
                const { pid, args } = newest;
                // Only scripts that have ended bring their log.
                const log =
                    'logs' in newest
                        ? (newest.logs as unknown[]).map(String)
                        : ns.getScriptLogs(pid);
                return {
                    path,
                    running,
                    pid,
                    args,
                    ...(running && copies.length > 1
                        ? { copies: copies.length }
                        : {}),
                    log: log.slice(-lines),
                };
            });
        });
        return Promise.all(
            found.map(async (script) =>
                script.running || script.pid === undefined
                    ? script
                    : {
                          ...script,
                          ...(await howItEnded(script.pid, script.log)),
                      },
            ),
        );
    }

    return async (args) => {
        const lines = Math.max(Math.trunc(Number(args.lines ?? LINES)), 1);
        const paths = (args.paths ?? []) as string[];
        if ((args.pid === undefined) === (paths.length === 0)) {
            throw new Error('Give either `paths` or a `pid`.');
        }
        if (paths.length > 0) {
            return byPath(paths, String(args.host ?? 'home'), lines);
        }
        // This becomes part of some code, so it has to be a whole number.
        return byPid(Math.trunc(Number(args.pid)), lines);
    };
}
