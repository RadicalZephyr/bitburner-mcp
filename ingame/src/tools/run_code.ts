import type { NS } from '@ns';
import type { Queue } from '../queue.ts';

/** Where the code goes. Every run overwrites it. */
export const SCRIPT = 'mcp/run_code.js';

/** How long code may take. The MCP server gives up on us at 30 seconds. */
const LIMIT_MS = 25_000;

/** How long a killed script gets to tell us what it printed. */
const LAST_WORDS_MS = 1_000;

/** What `ns.run` (1GB) and `ns.kill` (0.5GB) add to our RAM. */
const EXTRA_GB = 1.5;

/**
 * Scripts share the page's globals. This one maps a run's id to the function
 * that takes its outcome, which gets the answer back without using the game's
 * ports, where it could collide with the player's scripts.
 */
const WAITING = '__bitburnerMcpRunCode';

/** How a script ended. Exactly one of the first three is there. */
interface Outcome {
    value?: unknown;
    error?: string;
    died?: true;
    logs: string[];
}

type Waiting = Map<string, (outcome: Outcome) => void>;

/**
 * Make the `run_code` tool. Each run is a script of its own, so it gets its
 * own RAM, and no mistake in it can take us down.
 *
 * @param ns - Netscript API
 * @param queue - The queue for our own `ns` calls; not held while code runs
 * @param limitMs - How long code may take
 * @returns The tool
 */
export function createRunCode(ns: NS, queue: Queue, limitMs = LIMIT_MS) {
    const page = globalThis as unknown as Record<string, Waiting | undefined>;
    const waiting = (page[WAITING] ??= new Map());
    const running = new Set<number>();
    let claimed = false;

    ns.atExit(() => {
        for (const pid of running) unlisted(ns, 'kill')(pid);
    }, 'run_code');

    /** Pay for `run` and `kill` the first time they're needed. */
    function claimRam() {
        if (claimed) return;
        const wanted = ns.ramOverride() + EXTRA_GB;
        // The game rounds to hundredths, and changes nothing if it can't fit.
        if (ns.ramOverride(wanted) < wanted - 0.005) {
            throw new Error(
                `There isn't enough free RAM to run code: mcp/mcp.js needs ${EXTRA_GB}GB more for itself first.`,
            );
        }
        claimed = true;
    }

    function start(id: string, code: string): number {
        claimRam();
        ns.write(SCRIPT, wrap(code), 'w');
        const pid = unlisted(ns, 'run')(SCRIPT, { temporary: true }, id);
        if (pid === 0) {
            const reason = ns.getScriptLogs().at(-1) ?? 'no reason given';
            throw new Error(`The code didn't start. ${withoutWrapper(reason)}`);
        }
        running.add(pid);
        return pid;
    }

    return async ({ code }: Record<string, unknown>) => {
        const id = `${Date.now()}-${Math.random()}`;
        const outcome = new Promise<Outcome>((resolve) =>
            waiting.set(id, resolve),
        );
        let pid: number | undefined;
        try {
            const started = await queue(() => start(id, String(code)));
            pid = started;
            let ended = await within(limitMs, outcome);
            const late = ended === undefined;
            if (late) {
                await queue(() => unlisted(ns, 'kill')(started));
                ended = await within(LAST_WORDS_MS, outcome);
            }
            return report(ended ?? { died: true, logs: [] }, late, limitMs);
        } finally {
            waiting.delete(id);
            if (pid !== undefined) running.delete(pid);
        }
    };
}

/** The tool's result, or an error that says what went wrong. */
function report(outcome: Outcome, late: boolean, limitMs: number) {
    const { error, died, logs } = outcome;
    if (error === undefined && !died) {
        return { value: outcome.value ?? null, logs };
    }
    const reason =
        error
        ?? (late
            ? `The code was still going after ${limitMs / 1000} seconds, so it was stopped.`
            : 'The code was killed before it finished.');
    const printed =
        logs.length > 0 ? `\n\nIt had printed:\n${logs.join('\n')}` : '';
    throw new Error(reason + printed);
}

/** What the promise resolves to, or nothing if it takes too long. */
async function within<T>(ms: number, promise: Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, ms, undefined);
    });
    try {
        return await Promise.race([promise, late]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * An `ns` function that the game doesn't charge for up front. It charges by
 * name, and doesn't look inside strings. We still pay when we call it, which
 * is what `claimRam` is for.
 */
function unlisted<Name extends keyof NS>(ns: NS, name: Name): NS[Name] {
    return ns[name];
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
    }, 'run_code');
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
    const line = thrown.stack?.match(/run_code\.js:(\d+):/)?.[1];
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
