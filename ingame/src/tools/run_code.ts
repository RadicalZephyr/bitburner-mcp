import type { Tool } from '../connection.ts';
import type { Runner } from '../runner.ts';

/**
 * Make the tool that runs whatever code it's given.
 *
 * @param runner - Runs code as a script
 * @returns The tool
 */
export function createRunCode(runner: Runner): Tool {
    return ({ code }) => runner('mcp/run_code.js', String(code));
}
