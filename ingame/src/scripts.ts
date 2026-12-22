import type { NS } from '@ns';
import type { OnDemand } from './on_demand.ts';

/** Starts and kills scripts. These are `ns` calls, so call them in the queue. */
export interface Scripts {
    /**
     * @param options - `temporary` leaves it out of the save, so it won't come
     * back when the game reloads
     * @returns The pid
     * @throws If it doesn't start, with the game's reason
     */
    start(
        file: string,
        args: NS['args'],
        options?: { temporary?: boolean; threads?: number },
    ): number;
    stop(pid: number): void;
}

/**
 * Start and kill scripts.
 *
 * @param ns - Netscript API
 * @param onDemand - Where `run` and `kill` come from
 * @returns The two calls
 */
export function createScripts(ns: NS, onDemand: OnDemand): Scripts {
    return {
        start(file, args, { temporary = false, threads = 1 } = {}) {
            // Never start what we couldn't afford to stop.
            onDemand.claim('run', 'kill');
            const pid = onDemand.use('run')(
                file,
                { temporary, threads },
                ...args,
            );
            if (pid === 0) {
                throw new Error(
                    ns.getScriptLogs().at(-1) ?? 'No reason given.',
                );
            }
            return pid;
        },
        stop(pid) {
            onDemand.use('kill')(pid);
        },
    };
}
