import { look, openPage, type Seen } from './tools/screen.ts';

/** How long the game gets to show the box for an error. */
const SHOW_MS = 200;

/** The last thing the game writes to a log, unless the script turned that off. */
const SAID =
    /^(Script finished running|Script crashed due to an error|main\(\) terminated|Script killed)/;

/** Where every error is, also when its box is closed. */
const OLDER =
    'The player finds errors that they closed, or that another box hides, on the **Active Scripts** page in the **Recent Errors** tab.';

/** What we can add about a script that ended without saying how. */
export interface Ending {
    /** What the game's box about it says. */
    error?: string;
    /** Why we can't tell. */
    ending?: string;
}

/** Finds out how scripts ended. */
export type HowItEnded = (
    pid: number,
    log: string[] | undefined,
) => Promise<Ending>;

/**
 * Make the function that finds out how a script ended. Its log usually says
 * so. After `ns.disableLog('ALL')` it doesn't, and then a crash is only in the
 * box that the game opens on the page.
 *
 * @param see - Reads the page
 * @param showMs - How long to wait for a box
 * @returns The function, which adds nothing if the log says it
 */
export function createHowItEnded(
    see: () => Seen = () => look(openPage()),
    showMs = SHOW_MS,
): HowItEnded {
    return async (pid, log) => {
        if (log === undefined || SAID.test(log.at(-1) ?? '')) return {};
        try {
            let box = errorBox(see());
            if (box?.pid !== pid) {
                // It can have crashed just now.
                await new Promise((resolve) => setTimeout(resolve, showMs));
                box = errorBox(see());
            }
            if (box?.pid === pid) return { error: box.text };
            if (box !== undefined) {
                return {
                    ending: `It didn't say how it ended. A box about an error in ${box.script} (pid ${box.pid}) is open in the game, and there's only ever one, so it can hide an error of this script. ${OLDER}`,
                };
            }
            return {
                ending: `It didn't say how it ended, because it turned that off with \`ns.disableLog('ALL')\`. No error is showing, so it probably finished. ${OLDER}`,
            };
        } catch {
            // Without the page there's nothing to add.
            return {};
        }
    };
}

interface Box {
    text: string;
    script: string;
    pid: number;
}

/** The game's box about an error in a script, if it's open. */
function errorBox({ dialogs }: Seen): Box | undefined {
    for (const { text } of dialogs) {
        // The game puts these into paths, to break long lines.
        const [, says, script, pid] =
            text
                .replaceAll('\u200b', '')
                .match(/^(\w+ ERROR\n.*?)\nScript: (.*)\nPID: (\d+)/s) ?? [];
        if (says === undefined || script === undefined) continue;
        return { text: withoutTheGame(says), script, pid: Number(pid) };
    }
    return undefined;
}

/** Without the lines of the stack that are the game's own code. */
function withoutTheGame(text: string): string {
    return text
        .split('\n')
        .filter((line) => !/^\s*at .*https?:\/\//.test(line))
        .join('\n');
}
