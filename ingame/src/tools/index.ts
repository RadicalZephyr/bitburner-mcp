import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { createFiles } from '../files.ts';
import type { OnDemand } from '../on_demand.ts';
import type { Queue } from '../queue.ts';
import type { Runner } from '../runner.ts';
import type { Scripts } from '../scripts.ts';
import { createAskPermission } from './ask_permission.ts';
import { createFactions } from './factions.ts';
import { createFileTools } from './files.ts';
import { createInstall } from './install.ts';
import { player } from './player.ts';
import { createRunCode } from './run_code.ts';
import { createRunScript } from './run_script.ts';
import { createScriptLog } from './script_log.ts';
import { createScreen } from './screen.ts';
import { createServers } from './servers.ts';
import { createStopScript } from './stop_script.ts';
import { createWaitUntil } from './wait_until.ts';
import { createWatch } from './watch.ts';

/**
 * Every tool the game can run. The names have to match `tools.json`, except
 * for `ask_permission` and the two halves of `install`, which only the MCP
 * server calls.
 *
 * Tools can overlap, so each one queues its own `ns` calls.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param scripts - Starts and kills scripts
 * @param onDemand - The `ns` functions that cost extra
 * @param runner - Runs code as a script
 * @returns The tools by name
 */
export function gameTools(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    onDemand: OnDemand,
    runner: Runner,
): Record<string, Tool> {
    const files = createFiles(scripts, onDemand);
    return {
        player: () => queue(() => player(ns)),
        ...createFileTools(ns, queue, files),
        screen: createScreen(),
        servers: createServers(ns, queue, runner, onDemand),
        factions: createFactions(ns, queue, runner),
        watch: createWatch(runner),
        wait_until: createWaitUntil(runner),
        script_log: createScriptLog(ns, queue, runner, onDemand),
        run_script: createRunScript(ns, queue, scripts, files, runner),
        stop_script: createStopScript(ns, queue, scripts, onDemand),
        run_code: createRunCode(runner),
        ...createInstall(ns, queue, files, runner),
        ask_permission: createAskPermission(ns, queue),
    };
}
