import type { NS } from '@ns';
import { leaveBridge, stopBridge } from './bridge.ts';
import { converse } from './connection.ts';
import { reachedLateGame } from './late_game.ts';
import { createOnDemand } from './on_demand.ts';
import { createQueue } from './queue.ts';
import { createRestart, enter } from './restart.ts';
import { createRunner } from './runner.ts';
import { createScripts } from './scripts.ts';
import { gameTools } from './tools/index.ts';
import { createScreen, look, openPage, type Seen } from './tools/screen.ts';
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
    const { reason: stoppedBy, lateGame: sawLateGame } = stopBridge();
    const url = String(ns.args[0] ?? DEFAULT_URL);
    // Every `ns` call from here on goes through the queue, except `asleep`.
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts);
    const tools = gameTools(ns, queue, scripts, onDemand, runner);
    const update = createUpdater(ns, queue, scripts);
    const log = (text: string) => {
        // Printing only fails when we've been killed, and `asleep` below
        // notices that too.
        queue(() => ns.print(text)).catch(() => undefined);
    };

    const restart = await createRestart(ns, queue);
    if (stoppedBy === 'reset') {
        // Now they know what it's about. We don't wait for the answer.
        restart.ask().catch(() => undefined);
    }

    const gameVersion = await queue(() => ns.ui.getGameInfo().version);
    const lateGame = reachedLateGame(ns, queue, runner, onDemand, sawLateGame);
    // It only fails when we've been killed.
    lateGame.catch(() => undefined);

    let socket: WebSocket | undefined;
    let replaced = false;
    const command = ['run', ns.getScriptName(), ...ns.args].join(' ');
    ns.atExit(() => {
        socket?.close();
        // Another copy of us is there already.
        if (replaced) return;
        leaveBridge({
            url,
            version: VERSION,
            command,
            // The game stops scripts before it changes anything else.
            before: lookNow(),
            see: () => look(openPage()),
            screen: createScreen(),
            open: (address) => new WebSocket(address),
            restart: restart.allowed()
                ? () => enter(openPage(), command)
                : undefined,
        });
    });

    // Reconnect until another copy of us takes over. Killing the script stops
    // it too: atExit closes the socket, and `asleep` throws ScriptDeath.
    for (;;) {
        log(`INFO: connecting to ${url}`);
        socket = new WebSocket(url);
        const ending = await converse(socket, {
            version: VERSION,
            tools,
            update,
            gameVersion,
            lateGame,
            log,
        });
        if (ending === 'replaced') {
            replaced = true;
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

/** The page, or nothing if we can't read it. Ending must never fail on that. */
function lookNow(): Seen | undefined {
    try {
        return look(openPage());
    } catch {
        return undefined;
    }
}
