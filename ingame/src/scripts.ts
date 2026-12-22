import type { NS } from '@ns';

/** What `ns.run` (1GB) and `ns.kill` (0.5GB) add to our RAM. */
const EXTRA_GB = 1.5;

/** Starts and kills scripts. These are `ns` calls, so call them in the queue. */
export interface Scripts {
    /**
     * @param temporary - Leave it out of the save, so it won't come back when
     * the game reloads
     * @returns The pid
     * @throws If it doesn't start, with the game's reason
     */
    start(file: string, args: NS['args'], temporary?: boolean): number;
    stop(pid: number): void;
}

/**
 * Start and kill scripts, paying for the RAM the first time. A player who
 * never needs either doesn't pay for them.
 *
 * @param ns - Netscript API
 * @returns The two calls
 */
export function createScripts(ns: NS): Scripts {
    let claimed = false;

    function claimRam() {
        if (claimed) return;
        const wanted = ns.ramOverride() + EXTRA_GB;
        // The game rounds to hundredths, and changes nothing if it can't fit.
        if (ns.ramOverride(wanted) < wanted - 0.005) {
            throw new Error(
                `There isn't enough free RAM: mcp/mcp.js needs ${EXTRA_GB}GB more for itself before it can start scripts.`,
            );
        }
        claimed = true;
    }

    return {
        start(file, args, temporary = false) {
            claimRam();
            const pid = unlisted(ns, 'run')(file, { temporary }, ...args);
            if (pid === 0) {
                throw new Error(
                    ns.getScriptLogs().at(-1) ?? 'No reason given.',
                );
            }
            return pid;
        },
        stop(pid) {
            claimRam();
            unlisted(ns, 'kill')(pid);
        },
    };
}

/**
 * An `ns` function that the game doesn't charge for up front. It charges by
 * name, and doesn't look inside strings. We still pay when we call it, which
 * is what `claimRam` is for.
 */
function unlisted<Name extends keyof NS>(ns: NS, name: Name): NS[Name] {
    return ns[name];
}
