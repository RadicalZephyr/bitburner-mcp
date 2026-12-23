import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { clean, OURS } from '../files.ts';
import type { OnDemand } from '../on_demand.ts';
import type { Queue } from '../queue.ts';
import type { Scripts } from '../scripts.ts';

const DEFAULT_MINUTES = 10;
/** `may_take_seconds` in `tools.json` has to be the same. */
const MAX_MINUTES = 25;

/** Often, because the script we wait for may start again right away. */
const LOOK_MS = 20;

/** How many copies to list. With more, only their number helps. */
const MAX_LISTED = 5;
/** How many lines to keep of the log of a copy we stop. */
const LAST_LINES = 10;

/** A copy we stopped, and the end of its log. */
interface Copy {
    host: string;
    pid: number;
    log: string[];
}

/**
 * Make the tool that stops every copy of a script, if need be at a moment when
 * another one isn't running.
 *
 * It does that from `mcp.js`, without a script of its own, because a home
 * that's full is a good reason to stop something.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls; not held while waiting
 * @param scripts - Starts and kills scripts
 * @param onDemand - The `ns` functions that cost extra
 * @returns The tool
 */
export function createStopScript(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    onDemand: OnDemand,
): Tool {
    const copiesOn = (host: string, path: string) =>
        onDemand
            .use('ps')(host)
            .filter(({ filename }) => filename === path)
            .map(({ pid }) => pid);

    function everyHost(): string[] {
        const hosts = new Set(['home']);
        for (const host of hosts) {
            for (const next of onDemand.use('scan')(host)) hosts.add(next);
        }
        return [...hosts];
    }

    function stopOn(hosts: string[], path: string): Copy[] {
        return hosts.flatMap((host) =>
            copiesOn(host, path).map((pid) => {
                // The game soon forgets it once it's stopped.
                const log = ns.getScriptLogs(pid).slice(-LAST_LINES);
                scripts.stop(pid);
                return { host, pid, log };
            }),
        );
    }

    return async (args, signal) => {
        const path = clean(args.path);
        if (path.startsWith(OURS)) {
            throw new Error(
                `${OURS} is for the MCP server's own files, and stopping those would cut you off from the game. Only the player does that.`,
            );
        }
        const everywhere = args.everywhere === true;
        if (everywhere && args.host !== undefined) {
            throw new Error('Give either `host` or `everywhere`, not both.');
        }
        const host = String(args.host ?? 'home');
        const after = args.after === undefined ? undefined : clean(args.after);
        const minutes = Number(args.max_minutes ?? DEFAULT_MINUTES);
        const limitMs = Math.min(Math.max(minutes, 0), MAX_MINUTES) * 60_000;

        /** The copies of `after` that we know of. */
        let busy: number[] = [];
        /**
         * Stop it, unless `after` is running. In one go, or that could start in
         * between.
         */
        const tryToStop = (): Copy[] | undefined => {
            if (signal?.aborted) throw new Error('The call was cancelled.');
            if (after !== undefined) {
                // One pid costs the game less than a list of everything.
                if (busy.some((pid) => onDemand.use('isRunning')(pid))) return;
                busy = copiesOn('home', after);
                if (busy.length > 0) return;
            }
            return stopOn(everywhere ? everyHost() : [host], path);
        };

        const began = Date.now();
        for (;;) {
            const stopped = await queue(tryToStop);
            const waitedSeconds = Math.round((Date.now() - began) / 1000);
            const waited = after === undefined ? {} : { waitedSeconds };
            if (stopped !== undefined) {
                return {
                    stopped: stopped.length,
                    ...(stopped.length <= MAX_LISTED
                        ? { copies: stopped }
                        : {}),
                    ...waited,
                };
            }
            if (Date.now() - began >= limitMs) {
                return {
                    stopped: 0,
                    timeRanOut: `${after} was still running, so nothing was stopped.`,
                    ...waited,
                };
            }
            await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
        }
    };
}
