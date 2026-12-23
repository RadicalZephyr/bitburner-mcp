import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { OURS, type Files } from '../files.ts';
import type { Queue } from '../queue.ts';
import type { Runner } from '../runner.ts';
import { within } from '../within.ts';
import { explain } from './factions.ts';

/** How long the player has to answer. `may_take_seconds` has to be more. */
const ASK_MS = 5 * 60_000;

const STEP = `${OURS}install.js`;
/** What the game starts after the reset. */
const AFTER = `${OURS}after_install.js`;
/** What we knew before the install. */
const BEFORE = `${OURS}install.json`;
/** Only written after the reset, which is how we know that it happened. */
const DONE = `${OURS}installed.json`;

type Multipliers = Record<string, number>;

interface Before {
    id: string;
    began: number;
    installed: Record<string, number>;
    mults: Multipliers;
}

/** What became of it, if anything but an install did. */
type Outcome = 'refused' | 'unanswered';

/**
 * Make the two halves of installing augmentations. The game stops every script
 * in between, `mcp.js` too, so the first never answers when it works. The MCP
 * server then calls the second. No client can call either.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls; not held while the player thinks
 * @param files - Looks at files on home
 * @param runner - Runs code as a script
 * @param askMs - How long the player has to answer
 * @returns The tools
 */
export function createInstall(
    ns: NS,
    queue: Queue,
    files: Files,
    runner: Runner,
    askMs = ASK_MS,
): { install_augmentations: Tool; installed: Tool } {
    async function step(code: string): Promise<unknown> {
        try {
            return (await runner(STEP, code)).value;
        } catch (thrown) {
            throw new Error(`Nothing was installed. ${explain(thrown)}`);
        }
    }

    /** The answer, or nothing if there's none in time. */
    async function ask(
        text: string,
        signal: AbortSignal | undefined,
    ): Promise<boolean | undefined> {
        // In an object, or the queue would wait for the answer too.
        const { answer } = await queue(() => ({ answer: ns.prompt(text) }));
        const cancelled = new Promise<undefined>((resolve) =>
            signal?.addEventListener('abort', () => resolve(undefined)),
        );
        const given = await within(askMs, Promise.race([answer, cancelled]));
        if (given === undefined) {
            // We can't take the question back. By now the model may be doing
            // something else, so a yes can't count any more.
            const tell = async () => {
                if ((await answer) !== true) return;
                await queue(() => ns.alert(TOO_LATE));
            };
            tell().catch(() => undefined);
        }
        return given === undefined ? undefined : given === true;
    }

    return {
        async install_augmentations(args, signal): Promise<Outcome> {
            const { id, app, then } = args;
            if (then !== undefined) {
                await queue(() => {
                    const path = files.existing(then);
                    if (path.startsWith(OURS)) {
                        throw new Error(
                            `${OURS} is for the MCP server's own files.`,
                        );
                    }
                    files.ramOf(path);
                });
            }
            const { waiting, mults } = (await step(LOOK)) as {
                waiting: Record<string, number>;
                mults: Multipliers;
            };
            if (Object.keys(waiting).length === 0) {
                throw new Error(
                    'No augmentations are bought and waiting, so there is nothing to install.',
                );
            }
            // Anything but a clear no means that we ask.
            if (args.ask !== false) {
                const yes = await ask(question(String(app), waiting), signal);
                if (yes === undefined) return 'unanswered';
                if (!yes) return 'refused';
            }
            if (signal?.aborted) return 'unanswered';
            const before: Before = {
                id: String(id),
                began: Date.now(),
                installed: waiting,
                mults,
            };
            await queue(() => {
                ns.write(BEFORE, JSON.stringify(before), 'w');
                ns.write(
                    AFTER,
                    afterwards(before.id, ns.getScriptName(), ns.args),
                    'w',
                );
            });
            await step(INSTALL);
            throw new Error('The game installed nothing, and gave no reason.');
        },

        installed: ({ id }) =>
            queue(() => {
                const done = parse<{ id: string }>(ns.read(DONE));
                const before = parse<Before>(ns.read(BEFORE));
                if (before === undefined || done?.id !== id) {
                    throw new Error(
                        'Something stopped `mcp.js` before the installation, so nothing was installed.',
                    );
                }
                const now = ns.getPlayer().mults as unknown as Multipliers;
                const round = (factor = 1) => Number(factor.toFixed(3));
                const changed = Object.entries(now).flatMap(
                    ([name, factor]) => {
                        const was = round(before.mults[name]);
                        const is = round(factor);
                        return was === is ? [] : [[name, [was, is]]];
                    },
                );
                return {
                    installed: before.installed,
                    tookSeconds: Math.round((Date.now() - before.began) / 1000),
                    multipliers: Object.fromEntries(changed),
                };
            }),
    };
}

const TOO_LATE =
    'That question was too old, so nothing was installed. If you still want to, tell your AI app.';

function question(app: string, waiting: Record<string, number>): string {
    const names = Object.entries(waiting).map(([name, times]) =>
        times > 1 ? `${name} (${times} times)` : name,
    );
    return `${app} wants to install these augmentations now:\n\n${names.join('\n')}\n\nYou lose your money and your other servers, and every script stops. Your files, and the RAM of your home computer, stay.\n\nInstall them now?`;
}

/** Code for the runner: what's waiting, and the multipliers without it. */
export const LOOK = `
const s = ns.singularity;
const waiting = {};
for (const name of s.getOwnedAugmentations(true).slice(s.getOwnedAugmentations(false).length)) {
    waiting[name] = (waiting[name] ?? 0) + 1;
}
return { waiting, mults: ns.getPlayer().mults };`;

/** Code for the runner. It gets killed along with everything else. */
export const INSTALL = `
return ns.singularity.installAugmentations(${JSON.stringify(AFTER)});`;

/**
 * The game starts a script without arguments after a reset, and ours may need
 * its address. So this one starts it.
 */
function afterwards(id: string, self: string, args: NS['args']): string {
    return `export async function main(ns) {
    ns.write(${JSON.stringify(DONE)}, ${JSON.stringify(JSON.stringify({ id }))}, 'w');
    ns.run(${[self, 1, ...args].map((arg) => JSON.stringify(arg)).join(', ')});
}
`;
}

function parse<T>(json: string): T | undefined {
    try {
        return JSON.parse(json) as T;
    } catch {
        return undefined;
    }
}
