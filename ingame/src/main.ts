import type { NS } from '@ns';
import { converse } from './connection.ts';
import { createOnDemand } from './on_demand.ts';
import { createQueue } from './queue.ts';
import { createScripts } from './scripts.ts';
import { gameTools } from './tools/index.ts';
import { createUpdater } from './updater.ts';
import { VERSION } from './version.ts';

/**
 * Where the host-side MCP server listens. Override with the first script
 * argument: `run mcp/mcp.js ws://localhost:12526`.
 */
const DEFAULT_URL = 'ws://localhost:12526';

/** Pause between reconnect attempts. */
const RECONNECT_MS = 5_000;

export async function main(ns: NS): Promise<void> {
    ns.disableLog('asleep');
    const url = String(ns.args[0] ?? DEFAULT_URL);
    // Every `ns` call from here on goes through the queue, except `asleep`.
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const tools = gameTools(ns, queue, scripts, onDemand);
    const update = createUpdater(ns, queue, scripts);
    const log = (text: string) => {
        // Printing only fails when we've been killed, and `asleep` below
        // notices that too.
        queue(() => ns.print(text)).catch(() => undefined);
    };

    let socket: WebSocket | undefined;
    ns.atExit(() => socket?.close());

    // Reconnect until another copy of us takes over. Killing the script stops
    // it too: atExit closes the socket, and `asleep` throws ScriptDeath.
    for (;;) {
        log(`INFO: connecting to ${url}`);
        socket = new WebSocket(url);
        const ending = await converse(socket, {
            version: VERSION,
            tools,
            update,
            log,
        });
        if (ending === 'replaced') {
            await queue(() =>
                ns.tprint(
                    `INFO: version ${VERSION} is stopping, because another copy connected to the MCP server.`,
                ),
            );
            return;
        }
        log(`WARN: disconnected, retrying in ${RECONNECT_MS / 1000}s`);
        await ns.asleep(RECONNECT_MS);
    }
}
