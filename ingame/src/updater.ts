import type { NS } from '@ns';
import type { Ending, Updater } from './connection.ts';
import type { Queue } from './queue.ts';
import type { Scripts } from './scripts.ts';
import { within } from './within.ts';

/** How long the new script gets to connect. */
const START_MS = 10_000;

/** Pause before trying again when the new script couldn't start. */
const RETRY_MS = 5_000;

/**
 * Make the function that replaces this script with another version: write it
 * over our own file, start it, and wait for the MCP server to say it has taken
 * over. Until then we stay, and if it doesn't work, we put our file back.
 *
 * @param ns - Netscript API
 * @param queue - The queue for `ns` calls
 * @param scripts - Starts and kills scripts
 * @param times - How long to wait for things
 * @returns The updater
 */
export function createUpdater(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    times = { start: START_MS, retry: RETRY_MS },
): Updater {
    /** A version that started and never connected. Trying it again would only
     * start it over and over. */
    let broken: string | undefined;
    const brokenMessage = (version: string) =>
        `Version ${version} started, but it never connected.`;

    return async ({ version, script }, ended, failed) => {
        if (version === broken) {
            failed(brokenMessage(version));
            return;
        }
        for (;;) {
            let launched: Launched;
            try {
                launched = await queue(() => launch(ns, scripts, script));
            } catch (thrown) {
                failed(
                    thrown instanceof Error ? thrown.message : String(thrown),
                );
                // Whatever is using the RAM may be gone by then.
                if (await within(times.retry, ended)) return;
                continue;
            }

            const ending: Ending | undefined = await within(times.start, ended);
            if (ending === 'replaced') return;
            // It never connected, or the MCP server went away before it could.
            // One of us has to go, and we're the one that's known to work.
            await queue(() => {
                scripts.stop(launched.pid);
                launched.restore();
            });
            if (ending === undefined) {
                broken = version;
                failed(brokenMessage(version));
            }
            return;
        }
    };
}

interface Launched {
    pid: number;
    /** Put our own code back in our file. */
    restore: () => void;
}

function launch(ns: NS, scripts: Scripts, script: string): Launched {
    const file = ns.getScriptName();
    const ours = ns.read(file);
    const restore = () => ns.write(file, ours, 'w');
    ns.write(file, script, 'w');
    try {
        return { pid: scripts.start(file, ns.args), restore };
    } catch (thrown) {
        restore();
        throw thrown;
    }
}
