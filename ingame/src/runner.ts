import type { NS } from '@ns';
import type { Queue } from './queue.ts';
import type { Scripts } from './scripts.ts';
import { within } from './within.ts';

/**
 * How long code may take, unless the tool asks for more. The MCP server gives
 * up on us at 30 seconds.
 */
const LIMIT_MS = 25_000;

/** How long a killed script gets to tell us what it printed. */
const LAST_WORDS_MS = 1_000;

/**
 * Scripts share the page's globals. This one maps a run's id to the function
 * that takes its outcome, which gets the answer back without using the game's
 * ports, where it could collide with the player's scripts.
 */
const WAITING = '__bitburnerMcpRunner';

/** The code never ran, most often because there's no RAM for it. */
export class NotStarted extends Error {}

/** What a script made of its code. */
export interface Result {
    value: unknown;
    /** What it printed with `ns.print`. */
    logs: string[];
}

/**
 * Runs code as a script of its own.
 *
 * @param file - Where the code goes; every run overwrites it
 * @param code - The body of an async function, with `ns` in scope
 * @param options - For slow tools: `extraMs` is time it may take on top of the
 * usual, which the tool also needs `may_take_seconds` in `tools.json` for, and
 * `signal` stops it early
 * @throws If it doesn't start, throws, dies or takes too long, with the reason
 */
export type Runner = (
    file: string,
    code: string,
    options?: { extraMs?: number; signal?: AbortSignal | undefined },
) => Promise<Result>;

/** How a script ended. Exactly one of the first three is there. */
interface Outcome {
    value?: unknown;
    error?: string;
    died?: true;
    logs: string[];
}

type Waiting = Map<string, (outcome: Outcome) => void>;

/**
 * Make the function that runs code as scripts. Each gets RAM of its own, which
 * comes back when it's done, and no mistake in one can take us down.
 *
 * @param ns - Netscript API
 * @param queue - The queue for our own `ns` calls; not held while code runs
 * @param scripts - Starts and kills scripts
 * @param usualMs - How long code may take
 * @returns The runner
 */
export function createRunner(
    ns: NS,
    queue: Queue,
    scripts: Scripts,
    usualMs = LIMIT_MS,
): Runner {
    const page = globalThis as unknown as Record<string, Waiting | undefined>;
    const waiting = (page[WAITING] ??= new Map());
    const running = new Set<number>();

    ns.atExit(() => {
        for (const pid of running) scripts.stop(pid);
    }, 'runner');

    function start(id: string, file: string, code: string): number {
        ns.write(file, wrap(code), 'w');
        let pid: number;
        try {
            pid = scripts.start(file, [id], { temporary: true });
        } catch (thrown) {
            const reason = (thrown as Error).message;
            throw new NotStarted(
                `The script didn't start. ${withoutWrapper(reason)}`,
            );
        }
        running.add(pid);
        return pid;
    }

    return async (file, code, { extraMs = 0, signal } = {}) => {
        const limitMs = usualMs + extraMs;
        const id = `${Date.now()}-${Math.random()}`;
        const outcome = new Promise<Outcome>((resolve) =>
            waiting.set(id, resolve),
        );
        let pid: number | undefined;
        const stop = () => {
            const started = pid;
            if (started === undefined) return;
            // This only fails if we're dead, and then it's stopped already.
            queue(() => scripts.stop(started)).catch(() => undefined);
        };
        try {
            const started = await queue(() => {
                if (signal?.aborted) throw new Error('The call was cancelled.');
                return start(id, file, code);
            });
            pid = started;
            signal?.addEventListener('abort', stop);
            // It could have been cancelled while the script was starting.
            if (signal?.aborted) stop();
            let ended = await within(limitMs, outcome);
            const late = ended === undefined;
            if (late) {
                await queue(() => scripts.stop(started));
                ended = await within(LAST_WORDS_MS, outcome);
            }
            return report(ended ?? { died: true, logs: [] }, late, limitMs);
        } finally {
            signal?.removeEventListener('abort', stop);
            waiting.delete(id);
            if (pid !== undefined) running.delete(pid);
        }
    };
}

/** The result, or an error that says what went wrong. */
function report(outcome: Outcome, late: boolean, limitMs: number): Result {
    const { error, died, logs } = outcome;
    if (error === undefined && !died) {
        return { value: outcome.value ?? null, logs };
    }
    const reason =
        error
        ?? (late
            ? `The script was still going after ${limitMs / 1000} seconds, so it was stopped.`
            : 'The script was killed before it finished.');
    const printed =
        logs.length > 0 ? `\n\nIt had printed:\n${logs.join('\n')}` : '';
    throw new Error(reason + printed);
}

/**
 * What comes before the code, on one line. The code's function has a name
 * because the game can't find the line in a stack frame without one.
 */
const BEFORE = `export async function main(ns) {
    const settle = globalThis.${WAITING}?.get(ns.args[0]);
    if (!settle) { ns.tprint('This is a leftover from the MCP server. It does nothing by itself.'); return; }
    ns.disableLog('ALL');
    ns.clearLog();
    let logs = [];
    ns.atExit(() => {
        logs = ns.getScriptLogs();
        setTimeout(() => settle({ died: true, logs }));
    }, 'runner');
    try {
        const value = await (async function code() { `.replace(/\n\s*/g, ' ');

/**
 * What comes after the code.
 *
 * Dying comes with an error too. If it's only ScriptDeath, the player or the
 * time limit killed the script. Otherwise it says why, and it gets in before
 * the `died` above.
 */
const AFTER = `
        })();
        settle({ value, logs: ns.getScriptLogs() });
    } catch (thrown) {
        if (thrown?.name === 'ScriptDeath') return;
        try { logs = ns.getScriptLogs(); } catch {}
        settle({ error: (${explain})(thrown), logs });
    }
}
`;

/**
 * The script that runs some code and hands over its outcome. The code starts
 * on the first line, so that line numbers in errors are the code's own.
 *
 * @param code - The body of an async function
 * @returns A Netscript script
 */
export function wrap(code: string): string {
    return BEFORE + code + AFTER;
}

/**
 * Say what was thrown and where. This becomes part of the script, so it can't
 * use anything from outside.
 */
function explain(thrown: unknown): string {
    if (!(thrown instanceof Error)) {
        // The game's errors have a stack, ending with a line for our wrapper.
        return String(thrown).replace(/\n[^\n]*@(async )?main$/, '');
    }
    // Not `exec`, which would cost what `ns.exec` does.
    const line = thrown.stack?.match(/mcp\/\w+\.js:(\d+):/)?.[1];
    return line === undefined
        ? String(thrown)
        : `${String(thrown)} (line ${line})`;
}

/** Take our part of the first line out of the position of a syntax error. */
function withoutWrapper(reason: string): string {
    return reason.replace(
        /\b(Line 1, Column: |1:)(\d+)/g,
        (_, before: string, column: string) =>
            `${before}${Math.max(0, Number(column) - BEFORE.length)}`,
    );
}
