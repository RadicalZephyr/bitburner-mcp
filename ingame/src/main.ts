import type { NS } from '@ns';
import { version } from '../package.json';
import { converse } from './connection.ts';
import { createQueue } from './queue.ts';
import { gameTools } from './tools/index.ts';

/**
 * Where the host-side MCP server listens. Override with the first script
 * argument: `run mcp/mcp.js ws://localhost:12526`.
 */
const DEFAULT_URL = 'ws://localhost:12526';

/** Pause between reconnect attempts. */
const RECONNECT_MS = 5_000;

const GOODBYES = {
    outdated:
        'ERROR: mcp/mcp.js is a different version from the MCP server. Update it and run it again.',
    replaced:
        'WARN: another mcp/mcp.js connected to the MCP server, so this one is stopping.',
};

export async function main(ns: NS): Promise<void> {
    ns.disableLog('asleep');
    const url = String(ns.args[0] ?? DEFAULT_URL);
    const tools = gameTools(ns);
    // Every `ns` call from here on goes through the queue, except `asleep`.
    const queue = createQueue();
    const log = (text: string) => {
        // Printing only fails when we've been killed, and `asleep` below
        // notices that too.
        queue(() => ns.print(text)).catch(() => undefined);
    };

    let socket: WebSocket | undefined;
    ns.atExit(() => socket?.close());

    // Reconnect until the MCP server turns us away. Killing the script stops
    // it too: atExit closes the socket, and `asleep` throws ScriptDeath.
    for (;;) {
        log(`INFO: connecting to ${url}`);
        socket = new WebSocket(url);
        const ending = await converse(socket, { version, tools, queue, log });
        if (ending !== 'closed') {
            await queue(() => ns.tprint(GOODBYES[ending]));
            return;
        }
        log(`WARN: disconnected, retrying in ${RECONNECT_MS / 1000}s`);
        await ns.asleep(RECONNECT_MS);
    }
}
