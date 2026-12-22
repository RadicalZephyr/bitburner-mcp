import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { clean, OURS, type Files } from '../files.ts';
import type { Queue } from '../queue.ts';

/**
 * Make the tools for files on home, the server we run on.
 *
 * @param ns - Netscript API
 * @param queue - The one queue for `ns` calls
 * @param files - Looks at files on home
 * @returns The tools by name
 */
export function createFileTools(
    ns: NS,
    queue: Queue,
    files: Files,
): Record<string, Tool> {
    return {
        list_files: ({ filter }) =>
            queue(() => files.list(String(filter ?? ''))),

        read_file: ({ path }) => queue(() => ns.read(files.existing(path))),

        check_ram: ({ path }) =>
            queue(() => ({ gb: files.ramOf(files.existing(path)) })),

        write_file: (args) =>
            queue(() => {
                const path = clean(args.path);
                if (path.startsWith(OURS)) {
                    throw new Error(
                        `${OURS} is for the MCP server's own files. Write somewhere else.`,
                    );
                }
                const replaced = files.exists(path);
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
