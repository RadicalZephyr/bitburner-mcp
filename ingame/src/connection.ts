/**
 * A tool's in-game half. What it returns has to survive JSON. Calls can
 * overlap, so it has to queue its own `ns` calls.
 */
export type Tool = (args: Record<string, unknown>) => unknown;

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

/** The parts of `WebSocket` we use. */
export type Socket = Pick<
    WebSocket,
    'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'
>;

export interface Options {
    /** Our version. The MCP server's has to be the same. */
    version: string;
    tools: Record<string, Tool>;
    update: Updater;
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
    | {
          type: 'call';
          id: number;
          tool: string;
          args: Record<string, unknown>;
      };

type FromGame =
    | { type: 'hello'; version: string }
    | { type: 'update_failed'; message: string }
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

    const send = (frame: FromGame) => socket.send(JSON.stringify(frame));

    async function answer(id: number, name: string, args: object) {
        const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
        if (tool === undefined) {
            const message = `The game has no tool called ${name}.`;
            send({ type: 'error', id, code: 'unknown_tool', message });
            return;
        }
        try {
            const value = await tool({ ...args });
            send({ type: 'result', id, value });
        } catch (thrown) {
            if (isScriptDeath(thrown)) {
                // We've been killed. Go quiet instead of answering on.
                socket.close();
                return;
            }
            const message = describe(thrown);
            send({ type: 'error', id, code: 'failed', message });
        }
    }

    const ended = new Promise<Ending>((resolve) => {
        socket.onopen = () => send({ type: 'hello', version });
        socket.onclose = () => {
            resolve(ending);
        };
        socket.onmessage = (event: MessageEvent<string>) => {
            const frame = parse(event.data);
            switch (frame?.type) {
                case 'welcome':
                    log(`SUCCESS: connected as version ${version}`);
                    break;
                case 'outdated':
                    log(`INFO: updating from ${version} to ${frame.version}`);
                    // Its `ns` calls only throw once we're dead.
                    update(frame, ended, (message) => {
                        log(`ERROR: update failed: ${message}`);
                        send({ type: 'update_failed', message });
                    }).catch(() => socket.close());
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
