import { converse, type Socket, type Tool } from './connection.ts';
import type { Seen } from './tools/screen.ts';

/** How long the game gets to show what it's doing after it stopped us. */
const SETTLE_MS = 1_500;
/** Pause between attempts to connect. */
const RETRY_MS = 5_000;
/** After this, nobody is coming back. */
const MAX_MS = 60 * 60_000;

/** Where the page keeps the bridge, for the next `mcp.js` to find. */
const PLACE = Symbol.for('bitburner-mcp bridge');

/** What the game did when it stopped us, as far as the page shows. */
export type Reason = 'tutorial' | 'hidden' | 'reset';

const EXPLANATIONS: Record<Reason, string> = {
    tutorial:
        "The tutorial stopped it, and the terminal takes no other commands until that's over. Help the player with it if they're stuck. Once it's over, ask them to type this in the game's terminal:",
    hidden: "The game stopped every script, and there's no terminal on this screen. Once it's back, ask the player to type this there:",
    reset: "The game stopped every script. Ask the player to type this in the game's terminal:",
};

export interface Options {
    url: string;
    version: string;
    /** What starts `mcp.js` again. */
    command: string;
    /** The page at the moment we were stopped, if it could be read. */
    before: Seen | undefined;
    /** Reads the page now. */
    see: () => Seen;
    screen: Tool;
    open: (url: string) => Socket;
    times?: { settle: number; retry: number; max: number };
}

export interface Bridge {
    stop: () => void;
    /** Resolves when it's over. */
    done: Promise<void>;
}

/**
 * Why the game stopped us, or nothing if it looks like the player did. Then we
 * have to stay away, because that's how they turn us off.
 *
 * @param before - The page when we were stopped
 * @param after - The page a moment later
 * @returns What happened
 */
export function reasonToStay(
    before: Seen | undefined,
    after: Seen,
): Reason | undefined {
    if (after.tutorial !== undefined) return 'tutorial';
    if (after.bare) return 'hidden';
    const [then, now] = [levelIn(before), levelIn(after)];
    if (then !== undefined && now !== undefined && now < then) return 'reset';
    const wokeUp = after.dialogs.some(({ text }) =>
        text.includes('scientists put you under'),
    );
    return wokeUp ? 'reset' : undefined;
}

/** The hacking level in the corner, like "Hack 1,453". */
function levelIn(seen: Seen | undefined): number | undefined {
    const [, level] = seen?.stats?.match(/\bHack ([\d.,\s]+)/) ?? [];
    return level ? Number(level.replace(/\D/g, '')) : undefined;
}

/**
 * Keep the MCP server connected to the page after the game has stopped
 * `mcp.js`, so that `screen` still works. It only looks: everything else is
 * answered with what to do. It lives on the page, not in a script, so it can't
 * use `ns`.
 *
 * @param options - What it needs from the script that ended
 * @returns The bridge, which ends by itself if there's no reason for it
 */
export function buildBridge(options: Options): Bridge {
    const { url, version, command, before, see, screen, open } = options;
    const { settle, retry, max } = options.times ?? {
        settle: SETTLE_MS,
        retry: RETRY_MS,
        max: MAX_MS,
    };
    let stopped = false;
    let socket: Socket | undefined;
    const stop = () => {
        stopped = true;
        socket?.close();
    };

    async function stay(): Promise<void> {
        await pause(settle);
        // Another `mcp.js` can be here already.
        if (stopped) return;
        const reason = reasonToStay(before, see());
        if (reason === undefined) return;

        const missing = () =>
            `\`mcp/mcp.js\` isn't running in the game, so only \`screen\` works right now. ${EXPLANATIONS[reason]}\n\n${command}\n\nThen wait until they say it's done.`;
        const timer = setTimeout(stop, max);
        while (!stopped) {
            socket = open(url);
            const ending = await converse(socket, {
                version,
                tools: { screen },
                missing,
                // That takes `ns`. The next `mcp.js` does it.
                update: async (_update, _ended, failed) => failed(missing()),
                log: () => undefined,
            });
            if (ending === 'replaced') break;
            if (!stopped) await pause(retry);
        }
        clearTimeout(timer);
    }

    // If the page can't be read, there's nothing for us to do.
    return { stop, done: stay().catch(() => undefined) };
}

/** Leave a bridge on the page, where the next `mcp.js` finds it. */
export function leaveBridge(options: Options): void {
    Reflect.set(globalThis, PLACE, buildBridge(options));
}

/**
 * Stop the bridge that an earlier `mcp.js` left. The MCP server talks to
 * whoever connected last, so it could take our place.
 */
export function stopBridge(): void {
    (Reflect.get(globalThis, PLACE) as Bridge | undefined)?.stop();
    Reflect.deleteProperty(globalThis, PLACE);
}

function pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
