import type { NS } from '@ns';
import { OURS } from './files.ts';
import type { OnDemand } from './on_demand.ts';
import type { Queue } from './queue.ts';
import type { Runner } from './runner.ts';

/** Belongs to the save. It's only there once the player has got that far. */
const FILE = `${OURS}late_game.json`;

/** Home starts with this much, in GB, once they've finished a BitNode. */
const HOME_RAM = 32;

/** Pause before asking the game again, if there was no room for the script. */
const AGAIN_MS = 5 * 60_000;

/**
 * Find out whether the player has finished a BitNode, which is when the game
 * itself starts to talk about them. Asking takes a script with 2.6GB for a
 * moment, so we only do that where there's enough RAM for it to be possible.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param runner - Runs code as a script
 * @param onDemand - The `ns` functions that cost extra
 * @param seen - Whether the bridge has seen them get there
 * @param againMs - Pause before asking again
 * @returns Resolves once we know that they have, and never if they haven't
 */
export async function reachedLateGame(
    ns: NS,
    queue: Queue,
    runner: Runner,
    onDemand: OnDemand,
    seen: boolean,
    againMs = AGAIN_MS,
): Promise<void> {
    if (!seen && (await queue(() => ns.read(FILE))) !== '') return;
    if (!seen && !(await ask(queue, runner, onDemand, againMs))) {
        return new Promise(() => undefined);
    }
    await queue(() => ns.write(FILE, JSON.stringify({ reached: true }), 'w'));
}

async function ask(
    queue: Queue,
    runner: Runner,
    onDemand: OnDemand,
    againMs: number,
): Promise<boolean> {
    for (;;) {
        // Once we're dead this throws, which ends the loop.
        const ram = await queue(() =>
            onDemand.fits('getServerMaxRam')
                ? onDemand.use('getServerMaxRam')('home')
                : undefined,
        );
        if (ram !== undefined && ram < HOME_RAM) return false;
        if (ram !== undefined) {
            try {
                const { value } = await runner(`${OURS}late_game.js`, ASK);
                return value === true;
            } catch {
                // Home is full. That can change.
            }
        }
        await new Promise((resolve) => setTimeout(resolve, againMs));
    }
}

/** Code for the runner. */
export const ASK = `
const { currentNode, ownedSF } = ns.getResetInfo();
return currentNode !== 1 || ownedSF.size > 0;`;
