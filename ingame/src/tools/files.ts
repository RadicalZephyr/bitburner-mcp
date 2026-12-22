import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import type { OnDemand } from '../on_demand.ts';
import type { Queue } from '../queue.ts';
import type { Scripts } from '../scripts.ts';

/** Where the MCP server keeps its own files. */
const OURS = 'mcp/';

type Args = Record<string, unknown>;

/**
 * Make the tools for files on home, the server we run on.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param scripts - Starts and kills scripts
 * @param onDemand - The `ns` functions that cost extra
 * @returns The tools by name
 */
export function createFileTools(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    onDemand: OnDemand,
): Record<string, Tool> {
    const list = (filter: string) => onDemand.use('ls')('home', filter);
    const exists = (path: string) => list(path).includes(path);

    function existing(args: Args): string {
        const path = clean(args.path);
        if (!exists(path)) throw new Error(`There is no ${path} on home.`);
        return path;
    }

    /**
     * The game's reason for not knowing what a script costs. Only `ns.run`
     * gives it, and it can't start a script without knowing.
     */
    function whyNot(path: string): string {
        let pid: number;
        try {
            pid = scripts.start(path, [], true);
        } catch (thrown) {
            return (thrown as Error).message;
        }
        scripts.stop(pid);
        return 'The game gave no reason.';
    }

    return {
        list_files: ({ filter }) => queue(() => list(String(filter ?? ''))),

        read_file: (args) => queue(() => ns.read(existing(args))),

        check_ram: (args) =>
            queue(() => {
                const path = existing(args);
                const gb = onDemand.use('getScriptRam')(path, 'home');
                if (gb > 0) return { gb };
                throw new Error(
                    `The game can't work out what ${path} needs. ${whyNot(path)}`,
                );
            }),

        write_file: (args) =>
            queue(() => {
                const path = clean(args.path);
                if (path.startsWith(OURS)) {
                    throw new Error(
                        `${OURS} is for the MCP server's own files. Write somewhere else.`,
                    );
                }
                const replaced = exists(path);
                if (replaced && args.replace !== true) {
                    throw new Error(
                        `${path} already exists, so nothing was written. Read it first. If the player wants it changed, call this again with \`replace\` set to true.`,
                    );
                }
                ns.write(path, String(args.content), 'w');
                return { path, replaced };
            }),
    };
}

/**
 * A path the way the game lists it. It takes others too, but resolves them
 * against the folder that `mcp.js` is in, which nobody would expect.
 */
function clean(given: unknown): string {
    const path = String(given).replace(/^\//, '');
    const parts = path.split('/');
    if (parts.some((part) => ['', '.', '..'].includes(part))) {
        throw new Error(
            `${path} isn't a full path. Give one like \`hack.js\` or \`lib/network.js\`.`,
        );
    }
    return path;
}
