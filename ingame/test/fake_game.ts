import vm from 'node:vm';
import type { NS } from '@ns';

/** What `ns` calls throw once their script is dead. */
class ScriptDeath extends Error {
    override name = 'ScriptDeath';
}

/** A script in the fake game, following the game's rules for `ns` calls. */
class Process {
    logs: string[] = [];
    dead = false;
    exits = new Map<string, () => void>();
    pending: ((reason: unknown) => void) | undefined;

    /** Every `ns` call but `asleep` starts with this. */
    enter() {
        if (this.dead) throw new ScriptDeath();
        if (this.pending) {
            this.die();
            throw 'CONCURRENCY ERROR';
        }
    }

    die() {
        if (this.dead) return;
        this.pending?.(new ScriptDeath());
        this.pending = undefined;
        for (const callback of this.exits.values()) callback();
        this.dead = true;
    }

    /** The `ns` calls that every script here can make. */
    base(args: unknown[]) {
        return {
            args,
            print: (text: string) => {
                this.enter();
                this.logs.push(text);
            },
            tprint: () => this.enter(),
            disableLog: () => this.enter(),
            clearLog: () => {
                this.enter();
                this.logs = [];
            },
            getScriptLogs: () => {
                this.enter();
                return [...this.logs];
            },
            atExit: (callback: () => void, id = 'default') => {
                this.enter();
                this.exits.set(id, callback);
            },
            sleep: (ms: number) => {
                this.enter();
                const slept = new Promise<void>((resolve, reject) => {
                    const timer = setTimeout(() => {
                        this.pending = undefined;
                        resolve();
                    }, ms);
                    // A script nobody stops mustn't keep the tests running.
                    timer.unref();
                    this.pending = (reason) => {
                        clearTimeout(timer);
                        reject(reason);
                    };
                });
                // The game doesn't mind if nobody awaits this.
                slept.catch(() => undefined);
                return slept;
            },
        };
    }
}

/** Where the first line of a script breaks, if it does. */
function syntaxErrorColumn(script: string): number | undefined {
    try {
        new vm.Script(script.replace('export ', '       '));
        return undefined;
    } catch (error) {
        // The stack has the line, then a line with carets under the mistake.
        return String((error as Error).stack)
            .split('\n')[2]
            ?.indexOf('^');
    }
}

/**
 * Enough of the game to run `run_code`, with `mcp.js` as its first script.
 *
 * @param freeGb - RAM left for `mcp.js` to claim
 * @param self - The file `mcp.js` runs from
 * @param args - Its arguments
 * @returns The game, with `ns` as `mcp.js` sees it
 */
export function fakeGame(
    freeGb = 100,
    self = 'mcp/mcp.js',
    args: unknown[] = [],
) {
    const resident = new Process();
    const scripts = new Map<number, Process>();
    const files = new Map([[self, 'our own code']]);
    const started: unknown[][] = [];
    /** Can change, like when the player kills something. */
    const free = { gb: freeGb };
    const claims: number[] = [];
    let ram = 2.1;
    /** What `mcp.js` has used, which the game never forgets. */
    const used = new Map<string, number>();
    const pay = (name: string, gb: number) => {
        resident.enter();
        used.set(name, gb);
        const total = [...used.values()].reduce((sum, cost) => sum + cost, 2.1);
        if (total > ram + 0.001) throw 'RAM USAGE ERROR';
    };

    const ns = {
        ...resident.base(args),
        getScriptName: () => {
            resident.enter();
            return self;
        },
        read: (file: string) => {
            resident.enter();
            return files.get(file) ?? '';
        },
        getPlayer: () => {
            resident.enter();
            return { skills: {}, money: 1 };
        },
        ramOverride: (wanted = 0) => {
            resident.enter();
            if (wanted > 0) claims.push(wanted);
            if (wanted >= 2.1 && wanted - ram <= free.gb) ram = wanted;
            return ram;
        },
        write: (file: string, text: string) => {
            resident.enter();
            files.set(file, text);
        },
        run: (file: string, _options: unknown, ...args: unknown[]) => {
            pay('run', 1);
            const text = files.get(file) ?? '';
            if (text.includes('TOO BIG')) {
                resident.logs.push('run: This script requires 26.60GB of RAM.');
                return 0;
            }
            const column = syntaxErrorColumn(text);
            if (column !== undefined) {
                resident.logs.push(
                    `run: Syntax error. Error location: Line 1, Column: ${column}. Error message: Unexpected token (1:${column}).`,
                );
                return 0;
            }
            const pid = scripts.size + 1;
            const script = new Process();
            scripts.set(pid, script);
            started.push([file, ...args]);
            const end = () => script.die();
            // Named like the game names it, so that stacks look the same.
            const named = `${text}\n//# sourceURL=home/${file}`;
            import(`data:text/javascript,${encodeURIComponent(named)}`)
                .then((module) => module.main(script.base(args)))
                .then(end, end);
            return pid;
        },
        ls: (_host: string, filter = '') => {
            pay('ls', 0.2);
            return [...files.keys()]
                .filter((file) => `/${file}`.includes(filter))
                .sort();
        },
        getScriptRam: (file: string) => {
            pay('getScriptRam', 0.1);
            const text = files.get(file);
            if (text === undefined) return 0;
            return syntaxErrorColumn(text) === undefined ? 1.6 : 0;
        },
        kill: (pid: number) => {
            pay('kill', 0.5);
            const script = scripts.get(pid);
            if (!script || script.dead) return false;
            script.die();
            return true;
        },
    };
    return {
        ns: ns as unknown as NS,
        resident,
        scripts,
        claims,
        files,
        started,
        free,
    };
}
