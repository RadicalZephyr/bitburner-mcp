import type { OnDemand } from './on_demand.ts';
import type { Scripts } from './scripts.ts';

/** Where the MCP server keeps its own files. */
export const OURS = 'mcp/';

/** Questions about files on home. These are `ns` calls: ask in the queue. */
export interface Files {
    list(filter: string): string[];
    exists(path: string): boolean;
    /**
     * @returns The path, cleaned
     * @throws If there's no such file
     */
    existing(path: unknown): string;
    /**
     * @returns What a script costs per thread, in GB
     * @throws If the game can't tell, with its reason; often a syntax error
     */
    ramOf(path: string): number;
}

/**
 * Look at files on home, the server we run on.
 *
 * @param scripts - Starts and kills scripts
 * @param onDemand - The `ns` functions that cost extra
 * @returns The questions
 */
export function createFiles(scripts: Scripts, onDemand: OnDemand): Files {
    const list = (filter: string) => onDemand.use('ls')('home', filter);
    const exists = (path: string) => list(path).includes(path);

    /**
     * The game's reason for not knowing what a script costs. Only `ns.run`
     * gives it, and it can't start a script without knowing.
     */
    function whyNot(path: string): string {
        let pid: number;
        try {
            pid = scripts.start(path, [], { temporary: true });
        } catch (thrown) {
            return (thrown as Error).message;
        }
        scripts.stop(pid);
        return 'The game gave no reason.';
    }

    return {
        list,
        exists,
        existing(given) {
            const path = clean(given);
            if (!exists(path)) throw new Error(`There is no ${path} on home.`);
            return path;
        },
        ramOf(path) {
            const gb = onDemand.use('getScriptRam')(path, 'home');
            if (gb > 0) return gb;
            throw new Error(
                `The game can't work out what ${path} needs. ${whyNot(path)}`,
            );
        },
    };
}

/**
 * A path the way the game lists it. It takes others too, but resolves them
 * against the folder that `mcp.js` is in, which nobody would expect.
 *
 * @param given - What a model asked for
 * @returns The path
 */
export function clean(given: unknown): string {
    const path = String(given).replace(/^\//, '');
    const parts = path.split('/');
    if (parts.some((part) => ['', '.', '..'].includes(part))) {
        throw new Error(
            `${path} isn't a full path. Give one like \`hack.js\` or \`lib/network.js\`.`,
        );
    }
    return path;
}
