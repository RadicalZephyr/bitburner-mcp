import { createHash } from 'node:crypto';

/** What the source has where the version goes. */
const PLACEHOLDER = '__MCP_VERSION__';

/**
 * Give a built script its version: the release, and a hash of the code, so
 * that any change makes it a different version. The first line repeats it for
 * the MCP server, which reads it from its own copy (`mcp-server/src/script.rs`).
 *
 * @param code - The bundle, with the placeholder in it
 * @param release - The version in `package.json`
 * @returns The finished script
 */
export function stamp(code: string, release: string): string {
    if (!code.includes(PLACEHOLDER)) {
        throw new Error(`the bundle has no ${PLACEHOLDER} to replace`);
    }
    const hash = createHash('sha256').update(code).digest('hex').slice(0, 8);
    const version = `${release}+${hash}`;
    return `// bitburner-mcp ${version}\n${code.replaceAll(PLACEHOLDER, version)}`;
}
