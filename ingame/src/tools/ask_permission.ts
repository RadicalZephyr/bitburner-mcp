import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { OURS } from '../files.ts';
import type { Queue } from '../queue.ts';
import { within } from '../within.ts';

/** Belongs to the save, like the scripts it's about. Deleting it takes the answer back. */
const FILE = `${OURS}permission.json`;

/**
 * Short, because the player is looking at the chat, where it seems that nothing
 * happens. After this, the model tells them to look at the game.
 */
const ANSWER_MS = 20_000;

/** What can be allowed. Each includes the ones before it. */
const TIERS = ['writer', 'player'];

const QUESTIONS: Record<string, string> = {
    writer: 'wants to save scripts in your game. It can replace files, but not start them.',
    player: 'wants to save, start and stop scripts in your game. Scripts can do anything you can, like spending your money.',
};

/** What became of the question. `waiting` means that it's still on screen. */
type Outcome = 'allowed' | 'refused' | 'waiting';

/**
 * Make the tool that asks the player what the model may do. Only the MCP server
 * calls it, so it isn't in `tools.json`.
 *
 * A yes is remembered, even when it comes after we've stopped waiting. A no
 * isn't, because the player can change their mind.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls; not held while the player thinks
 * @param answerMs - How long to wait for an answer
 * @returns The tool
 */
export function createAskPermission(
    ns: NS,
    queue: Queue,
    answerMs = ANSWER_MS,
): Tool {
    /** The question on screen. A second one would replace it, and count as a no. */
    let open: { tier: string; answer: Promise<boolean> } | undefined;

    async function ask(tier: string, app: string): Promise<boolean> {
        const text = `${app} ${QUESTIONS[tier]}\n\nAllow it from now on?`;
        // In an object, or the queue would wait for the answer too. The game
        // doesn't mind other calls while a prompt is open.
        const { answer } = await queue(() => ({ answer: ns.prompt(text) }));
        if ((await answer) !== true) return false;
        await queue(() =>
            ns.write(FILE, JSON.stringify({ allowed: tier }), 'w'),
        );
        return true;
    }

    async function settle(
        tier: string,
        app: string,
        late: () => boolean,
    ): Promise<boolean> {
        for (;;) {
            const allowed = await queue(() => allowedIn(ns.read(FILE)));
            if (allowed >= TIERS.indexOf(tier)) return true;
            // Nobody is waiting any more, so don't put up another question.
            if (late()) return false;
            if (open === undefined) {
                const answer = ask(tier, app).finally(() => (open = undefined));
                open = { tier, answer };
                return answer;
            }
            if (open.tier === tier) return open.answer;
            await open.answer;
        }
    }

    return async (args): Promise<Outcome> => {
        const tier = String(args.tier);
        if (!TIERS.includes(tier)) {
            throw new Error(`There is no permission called ${tier}.`);
        }
        let late = false;
        const settled = settle(tier, String(args.app), () => late);
        // If we're killed after we stop waiting, nobody else hears about it.
        settled.catch(() => undefined);
        const allowed = await within(answerMs, settled);
        late = true;
        if (allowed === undefined) return 'waiting';
        return allowed ? 'allowed' : 'refused';
    };
}

/** What the file allows, as an index in `TIERS`, or -1. */
function allowedIn(json: string): number {
    try {
        const { allowed } = JSON.parse(json) as { allowed: string };
        return TIERS.indexOf(allowed);
    } catch {
        return -1;
    }
}
