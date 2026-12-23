import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import type { Queue } from '../queue.ts';
import { NotStarted, type Runner } from '../runner.ts';

/** What helps when the game's functions for this don't. */
const INSTEAD =
    "`screen` reads the same from the game's page, once the player opens the Factions page, a faction's augmentations, or the Augmentations page.";

const STEP = 'mcp/factions.js';

/** How the player stands with factions, and what they've bought. */
interface Standing {
    work: unknown;
    /** What they own, also if it isn't installed yet. */
    owned: string[];
    [other: string]: unknown;
}

/**
 * Make the tool that looks at factions and augmentations. The game only lets a
 * script do that late in the game, and it costs a lot of RAM. So it takes two
 * steps, and the second only if it's asked for.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createFactions(ns: NS, queue: Queue, runner: Runner): Tool {
    return async (args) => {
        const asked = (args.names ?? []) as string[];
        const names =
            asked.length > 0
                ? asked
                : await queue(() => ns.getPlayer().factions as string[]);
        const { owned, ...standing } = (await step(
            runner,
            standingWith(names),
        )) as Standing;
        if (args.augmentations !== true) return standing;
        const augmentations = await step(runner, soldBy(names, owned));
        return { ...standing, augmentations };
    };
}

async function step(runner: Runner, code: string): Promise<unknown> {
    try {
        return (await runner(STEP, code)).value;
    } catch (thrown) {
        throw new Error(explain(thrown));
    }
}

/** Say what helps when the game won't let us. */
export function explain(thrown: unknown): string {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    if (/requires Source-File 4/.test(message)) {
        return `The game only lets scripts see this in BitNode 4, or with Source-File 4. ${INSTEAD}`;
    }
    if (thrown instanceof NotStarted) {
        return `${message} This costs 16 times less in BitNode 4 or with level 3 of Source-File 4, and 4 times less with level 2. ${INSTEAD}`;
    }
    return message;
}

/**
 * Reputation, favor, and what's waiting to be installed.
 *
 * @param names - The factions
 * @returns Code for the runner, which makes a `Standing`
 */
export function standingWith(names: string[]): string {
    return `
const s = ns.singularity;
const installed = s.getOwnedAugmentations(false);
const owned = s.getOwnedAugmentations(true);
// Some can be bought again and again.
const waiting = {};
for (const name of owned.slice(installed.length)) waiting[name] = (waiting[name] ?? 0) + 1;
const factions = ${JSON.stringify(names)}.map((name) => {
    const favor = s.getFactionFavor(name);
    return {
        name,
        reputation: Math.round(s.getFactionRep(name)),
        favor: Number(favor.toFixed(1)),
        favorAfterInstall: Number((favor + s.getFactionFavorGain(name)).toFixed(1)),
    };
});
return { factions, work: s.getCurrentWork(), waitingToBeInstalled: waiting, owned };`;
}

/**
 * What factions sell that the player doesn't have, the most expensive first,
 * because each one makes the next more expensive.
 *
 * @param names - The factions
 * @param owned - What the player has already
 * @returns Code for the runner
 */
export function soldBy(names: string[], owned: string[]): string {
    return `
const s = ns.singularity;
const owned = new Set(${JSON.stringify([...new Set(owned)])});
const sellers = new Map();
for (const faction of ${JSON.stringify(names)}) {
    for (const name of s.getAugmentationsFromFaction(faction)) {
        // The one that can be bought again and again.
        if (owned.has(name) && name !== 'NeuroFlux Governor') continue;
        sellers.set(name, [...(sellers.get(name) ?? []), faction]);
    }
}
return [...sellers]
    .map(([name, factions]) => {
        const missing = s.getAugmentationPrereq(name).filter((other) => !owned.has(other));
        const effects = Object.entries(s.getAugmentationStats(name))
            .filter(([, factor]) => factor !== 1)
            .map(([what, factor]) => [what, Number(factor.toFixed(3))]);
        return {
            name,
            factions,
            price: Math.round(s.getAugmentationPrice(name)),
            reputation: Math.round(s.getAugmentationRepReq(name)),
            ...(missing.length > 0 ? { needsFirst: missing } : {}),
            effects: Object.fromEntries(effects),
        };
    })
    .sort((a, b) => b.price - a.price);`;
}
