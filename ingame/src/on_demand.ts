import type { NS } from '@ns';

/**
 * The `ns` functions we only pay for once they're used, and their cost in GB.
 *
 * The game charges a script up front for every `ns` function it names, but it
 * doesn't look inside strings. So these names have to stay strings: written as
 * plain property names, they'd be charged like any other.
 */
export const COSTS = new Map<Name, number>([
    ['run', 1],
    ['kill', 0.5],
    ['ls', 0.2],
    ['getScriptRam', 0.1],
    ['scan', 0.2],
    ['ps', 0.2],
    ['getRecentScripts', 0.2],
    ['isRunning', 0.1],
    ['hasRootAccess', 0.05],
    ['getServerMoneyAvailable', 0.1],
    ['getServerMaxMoney', 0.1],
    ['getServerSecurityLevel', 0.1],
    ['getServerMinSecurityLevel', 0.1],
    ['getServerRequiredHackingLevel', 0.1],
    ['getServerNumPortsRequired', 0.1],
    ['getServerGrowth', 0.1],
    ['getServerUsedRam', 0.05],
    ['getServerMaxRam', 0.05],
    ['getHackTime', 0.05],
    ['getGrowTime', 0.05],
    ['getWeakenTime', 0.05],
]);

export type Name =
    | 'run'
    | 'kill'
    | 'ls'
    | 'getScriptRam'
    | 'scan'
    | 'ps'
    | 'getRecentScripts'
    | 'isRunning'
    | 'hasRootAccess'
    | 'getServerMoneyAvailable'
    | 'getServerMaxMoney'
    | 'getServerSecurityLevel'
    | 'getServerMinSecurityLevel'
    | 'getServerRequiredHackingLevel'
    | 'getServerNumPortsRequired'
    | 'getServerGrowth'
    | 'getServerUsedRam'
    | 'getServerMaxRam'
    | 'getHackTime'
    | 'getGrowTime'
    | 'getWeakenTime';

/** `ns` functions paid for when they're first used. Use it in the queue. */
export interface OnDemand {
    /**
     * Pay for functions that will be needed together, all or none.
     *
     * @throws If there isn't enough free RAM
     */
    claim(...names: Name[]): void;
    /** Pay for functions if there's room, and say whether there was. */
    fits(...names: Name[]): boolean;
    /** Whether a function is paid for already. */
    has(name: Name): boolean;
    /** Pay for one function, and get it. */
    use<N extends Name>(name: N): NS[N];
}

/**
 * Keep `mcp.js` small for players who never use the tools that cost more.
 *
 * @param ns - Netscript API
 * @returns The functions in `COSTS`
 */
export function createOnDemand(ns: NS): OnDemand {
    const claimed = new Set<Name>();

    function claim(...names: Name[]) {
        const missing = names.filter((name) => !claimed.has(name));
        if (missing.length === 0) return;
        const extra = missing.reduce(
            (sum, name) => sum + (COSTS.get(name) ?? 0),
            0,
        );
        const wanted = ns.ramOverride() + extra;
        // The game rounds to hundredths, and changes nothing if it can't fit.
        if (ns.ramOverride(wanted) < wanted - 0.005) {
            throw new Error(
                `There isn't enough free RAM on home: mcp/mcp.js needs ${Number(extra.toFixed(2))}GB more for itself to do this.`,
            );
        }
        for (const name of missing) claimed.add(name);
    }

    return {
        claim,
        fits(...names) {
            try {
                claim(...names);
                return true;
            } catch {
                return false;
            }
        },
        has: (name) => claimed.has(name),
        use(name) {
            claim(name);
            return ns[name];
        },
    };
}
