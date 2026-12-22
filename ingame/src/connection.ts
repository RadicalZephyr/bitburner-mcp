import type { Queue } from './queue.ts';

/** A tool's in-game half. What it returns has to survive JSON. */
export type Tool = (args: Record<string, unknown>) => unknown;

/**
 * Why a connection is over. Only `closed` is worth reconnecting after: the
 * MCP server turned us away for good in the other two.
 */
export type Ending = 'closed' | 'outdated' | 'replaced';

/** The parts of `WebSocket` we use. */
export type Socket = Pick<
    WebSocket,
    'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'
>;

export interface Options {
    /** Our version. The MCP server's has to be the same. */
    version: string;
    tools: Record<string, Tool>;
    queue: Queue;
    log: (text: string) => void;
}

/** The frames are defined in `mcp-server/src/protocol.rs`. */
type ToGame =
    | { type: 'welcome' }
    | { type: 'outdated'; version: string }
    | { type: 'replaced' }
    | {
          type: 'call';
          id: number;
          tool: string;
          args: Record<string, unknown>;
      };

type FromGame =
    | { type: 'hello'; version: string }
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
    const { version, tools, queue, log } = options;
    let ending: Ending = 'closed';
    let open = true;

    const send = (frame: FromGame) => socket.send(JSON.stringify(frame));

    async function answer(id: number, name: string, args: object) {
        // The MCP server has already given up on this one, so don't start it.
        if (!open) return;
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

    return new Promise((resolve) => {
        socket.onopen = () => send({ type: 'hello', version });
        socket.onclose = () => {
            open = false;
            resolve(ending);
        };
        socket.onmessage = (event: MessageEvent<string>) => {
            const frame = parse(event.data);
            switch (frame?.type) {
                case 'welcome':
                    log('SUCCESS: connected');
                    break;
                case 'outdated':
                case 'replaced':
                    ending = frame.type;
                    socket.close();
                    break;
                case 'call': {
                    const { id, tool, args } = frame;
                    void queue(() => answer(id, tool, args));
                    break;
                }
                default:
                    log(`WARN: ignoring a frame we can't read: ${event.data}`);
            }
        };
    });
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
