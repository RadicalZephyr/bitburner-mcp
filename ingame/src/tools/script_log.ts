import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import type { Queue } from '../queue.ts';
import type { Runner } from '../runner.ts';
import { LINES, statusOf, type Status } from '../script_status.ts';

/**
 * Make the tool that reads what a script has printed.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createScriptLog(ns: NS, queue: Queue, runner: Runner): Tool {
    return async (args) => {
        // These become part of some code, so they have to be whole numbers.
        const pid = Math.trunc(Number(args.pid));
        const lines = Math.max(Math.trunc(Number(args.lines ?? LINES)), 1);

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
        return status;
    };
}
