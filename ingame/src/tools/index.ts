import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import type { OnDemand } from '../on_demand.ts';
import type { Queue } from '../queue.ts';
import type { Scripts } from '../scripts.ts';
import { createFileTools } from './files.ts';
import { player } from './player.ts';
import { createRunCode } from './run_code.ts';

/**
 * Every tool the game can run. The names have to match `tools.json`.
 *
 * Tools can overlap, so each one queues its own `ns` calls.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param scripts - Starts and kills scripts
 * @param onDemand - The `ns` functions that cost extra
 * @returns The tools by name
 */
export function gameTools(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    onDemand: OnDemand,
): Record<string, Tool> {
    return {
        player: () => queue(() => player(ns)),
        ...createFileTools(ns, queue, scripts, onDemand),
        run_code: createRunCode(ns, queue, scripts),
    };
}
