/** How many lines of a script's log to return if nobody says: the last ones. */
export const LINES = 50;

/** How a script is doing. */
export interface Status {
    running: boolean;
    /** What it printed, or nothing if the game doesn't know the script. */
    log?: string[];
}

/**
 * Wait for a script to end, but not for long, and get its log either way.
 *
 * @param pid - The script
 * @param seconds - How long to wait
 * @param lines - How many lines of its log to return
 * @returns Code for the runner, which makes a `Status`
 */
export function statusOf(pid: number, seconds: number, lines: number): string {
    return `
const end = Date.now() + ${seconds * 1000};
let running;
while ((running = ns.isRunning(${pid})) && Date.now() < end) await ns.sleep(100);
const log = running
    ? ns.getScriptLogs(${pid})
    : ns.getRecentScripts().find(({ pid }) => pid === ${pid})?.logs;
return { running, log: log?.slice(-${lines}) };`;
}
