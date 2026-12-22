import type { NS } from '@ns';

/**
 * The player's current state, without what a newcomer shouldn't see yet.
 * `getPlayer` also returns karma and entropy, which are spoilers, and dozens
 * of multipliers. Its playtime includes time offline, so it says how old the
 * save is and nothing about progress.
 *
 * @param ns - Netscript API
 * @returns The parts of `getPlayer` worth showing
 */
export function player(ns: NS) {
    const all = ns.getPlayer();
    const { intelligence, ...skills } = all.skills;
    return {
        money: all.money,
        hp: all.hp,
        // Intelligence stays 0 until the player unlocks it, and is a spoiler
        // until then.
        skills: intelligence > 0 ? all.skills : skills,
        hackingXp: Math.round(all.exp.hacking),
        city: all.city,
        location: all.location,
        jobs: all.jobs,
        factions: all.factions,
    };
}
