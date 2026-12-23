import type { NS } from '@ns';
import { OURS } from './files.ts';
import type { Queue } from './queue.ts';

/** Belongs to the save. Deleting it makes us ask again. */
const FILE = `${OURS}restart.json`;

const QUESTION =
    'The game stopped the connection to your AI app when you installed augmentations.\n\nMay it start itself again next time?';

/** Whether the bridge may start `mcp.js` again after a reset. */
export interface Restart {
    /** What the player said, or no if they haven't. Doesn't use `ns`. */
    allowed: () => boolean;
    /** Ask them, unless they've answered before. */
    ask: () => Promise<void>;
}

/**
 * Keep what the player says about starting again. The bridge can't ask, because
 * no script is running then, so `mcp.js` does once it's back.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls; not held while the player thinks
 * @returns The answer, and a way to ask
 */
export async function createRestart(ns: NS, queue: Queue): Promise<Restart> {
    let answer = await queue(() => answerIn(ns.read(FILE)));
    return {
        allowed: () => answer === true,
        async ask() {
            if (answer !== undefined) return;
            // In an object, or the queue would wait for the answer too.
            const asked = await queue(() => ({ said: ns.prompt(QUESTION) }));
            const said = (await asked.said) === true;
            answer = said;
            await queue(() =>
                ns.write(FILE, JSON.stringify({ allowed: said }), 'w'),
            );
        },
    };
}

function answerIn(text: string): boolean | undefined {
    try {
        const { allowed } = JSON.parse(text) as { allowed?: unknown };
        return typeof allowed === 'boolean' ? allowed : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Enter a command in the game's terminal, the way a player does.
 *
 * @param page - The game's page
 * @param command - What to enter
 * @returns Whether it could: not without a terminal, and not over something
 * that the player is typing
 */
export function enter(page: Document, command: string): boolean {
    const input = page.getElementById(
        'terminal-input',
    ) as HTMLInputElement | null;
    if (input === null || input.disabled || input.value !== '') return false;
    // React keeps its own setter on the input, which would hide the change.
    const { set } =
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
        ?? {};
    set?.call(input, command);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // It reads the command once the page has caught up.
    setTimeout(() => {
        input.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
    }, 100);
    return true;
}
