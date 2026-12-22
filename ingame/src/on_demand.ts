import type { NS } from '@ns';

/**
 * The `ns` functions we only pay for once they're used, and their cost in GB.
 *
 * The game charges a script up front for every `ns` function it names, but it
 * doesn't look inside strings. So these names have to stay strings: written as
 * plain property names, they'd be charged like any other.
 */
const COSTS = new Map<Name, number>([
    ['run', 1],
    ['kill', 0.5],
    ['ls', 0.2],
    ['getScriptRam', 0.1],
]);

type Name = 'run' | 'kill' | 'ls' | 'getScriptRam';

/** `ns` functions paid for when they're first used. Use it in the queue. */
export interface OnDemand {
    /**
     * Pay for functions that will be needed together, all or none.
     *
     * @throws If there isn't enough free RAM
     */
    claim(...names: Name[]): void;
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
                `There isn't enough free RAM on home: mcp/mcp.js needs ${extra}GB more for itself to do this.`,
            );
        }
        for (const name of missing) claimed.add(name);
    }

    return {
        claim,
        use(name) {
            claim(name);
            return ns[name];
        },
    };
}
