/**
 * A tool's in-game half. What it returns has to survive JSON. Calls can
 * overlap, so it has to queue its own `ns` calls.
 *
 * @param signal - Aborts when nobody is waiting any more, for slow tools
 */
export type Tool = (
    args: Record<string, unknown>,
    signal?: AbortSignal,
) => unknown;

/**
 * Why a connection is over. After `closed` we reconnect. After `replaced` we
 * stop, because another copy of us has taken over.
 */
export type Ending = 'closed' | 'replaced';

/**
 * Replaces us with another version.
 *
 * @param update - The version to become, and its code
 * @param ended - Resolves when the connection does; `replaced` means it worked
 * @param failed - Tells the MCP server what's wrong, as often as it takes
 */
export type Updater = (
    update: { version: string; script: string },
    ended: Promise<Ending>,
    failed: (message: string) => void,
) => Promise<void>;

/** `WebSocket.OPEN` */
const OPEN = 1;

/** The parts of `WebSocket` we use. */
export type Socket = Pick<
    WebSocket,
    'send' | 'close' | 'readyState' | 'onopen' | 'onmessage' | 'onclose'
>;

export interface Options {
    /** Our version. The MCP server's has to be the same. */
    version: string;
    tools: Record<string, Tool>;
    /** What to say about a tool that isn't in `tools`. */
    missing?: (name: string) => string;
    update: Updater;
    /** The game's version. */
    gameVersion?: string;
    /** Resolves once the player has finished a BitNode, if they have. */
    lateGame?: Promise<void>;
    log: (text: string) => void;
}

/**
 * The frames are defined in `mcp-server/src/protocol.rs`. `hello`, `outdated`,
 * `update_failed` and `replaced` can never change, or versions that differ
 * couldn't update each other.
 */
type ToGame =
    | { type: 'welcome' }
    | { type: 'outdated'; version: string; script: string }
    | { type: 'replaced' }
    | { type: 'ping' }
    | { type: 'cancel'; id: number }
    | {
          type: 'call';
          id: number;
          tool: string;
          args: Record<string, unknown>;
      };

type FromGame =
    | { type: 'hello'; version: string }
    | { type: 'update_failed'; message: string }
    | { type: 'game'; version: string }
    | { type: 'late_game' }
    | { type: 'pong' }
    | { type: 'result'; id: number; value: unknown }
    | { type: 'error'; id: number; code: ErrorCode; message: string };

type ErrorCode = 'unknown_tool' | 'failed';

/**
 * Speak the game protocol on a new socket until it closes.
 *
 * @param socket - Freshly constructed socket to the MCP server
 * @param options - What to say and which tools to run
 * @returns Why it's over
 */
export function converse(socket: Socket, options: Options): Promise<Ending> {
    const { version, tools, update, log } = options;
    let ending: Ending = 'closed';
    let open = true;
    /** The calls we're working on, by id. */
    const active = new Map<number, AbortController>();

    const send = (frame: FromGame) => {
        // A call can finish after the socket is gone, like when an install stops
        // us. The MCP server has failed it already, and the browser would only
        // complain in the console.
        if (socket.readyState === OPEN) socket.send(JSON.stringify(frame));
    };

    async function answer(id: number, name: string, args: object) {
        const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
        if (tool === undefined) {
            const message =
                options.missing?.(name)
                ?? `The game has no tool called ${name}.`;
            send({ type: 'error', id, code: 'unknown_tool', message });
            return;
        }
        const cancel = new AbortController();
        active.set(id, cancel);
        try {
            const value = await tool({ ...args }, cancel.signal);
            send({ type: 'result', id, value });
        } catch (thrown) {
            if (isScriptDeath(thrown)) {
                // We've been killed. Go quiet instead of answering on.
                socket.close();
                return;
            }
            const message = describe(thrown);
            send({ type: 'error', id, code: 'failed', message });
        } finally {
            active.delete(id);
        }
    }

    const ended = new Promise<Ending>((resolve) => {
        socket.onopen = () => send({ type: 'hello', version });
        socket.onclose = () => {
            open = false;
            // Nobody can get an answer any more.
            for (const cancel of active.values()) cancel.abort();
            resolve(ending);
        };
        socket.onmessage = (event: MessageEvent<string>) => {
            const frame = parse(event.data);
            switch (frame?.type) {
                case 'welcome':
                    log(`SUCCESS: connected as version ${version}`);
                    if (options.gameVersion !== undefined) {
                        send({ type: 'game', version: options.gameVersion });
                    }
                    options.lateGame?.then(
                        () => open && send({ type: 'late_game' }),
                        () => undefined,
                    );
                    break;
                case 'outdated':
                    log(`INFO: updating from ${version} to ${frame.version}`);
                    // Its `ns` calls only throw once we're dead.
                    update(frame, ended, (message) => {
                        log(`ERROR: update failed: ${message}`);
                        send({ type: 'update_failed', message });
                    }).catch(() => socket.close());
                    break;
                case 'ping':
                    // Only a page that isn't frozen gets here.
                    send({ type: 'pong' });
                    break;
                case 'cancel':
                    active.get(frame.id)?.abort();
                    break;
                case 'replaced':
                    ending = 'replaced';
                    socket.close();
                    break;
                case 'call': {
                    const { id, tool, args } = frame;
                    void answer(id, tool, args);
                    break;
                }
                default:
                    log(`WARN: ignoring a frame we can't read: ${event.data}`);
            }
        };
    });
    return ended;
}

function parse(text: string): ToGame | undefined {
    try {
        return JSON.parse(text) as ToGame;
    } catch {
        return undefined;
    }
}

/** The game throws this from any `ns` call once the script is killed. */
function isScriptDeath(thrown: unknown): boolean {
    return thrown instanceof Error && thrown.name === 'ScriptDeath';
}

/** Netscript throws plain strings as well as errors. */
function describe(thrown: unknown): string {
    return thrown instanceof Error ? thrown.message : String(thrown);
}
