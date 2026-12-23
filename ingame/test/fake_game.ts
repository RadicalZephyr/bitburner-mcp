import vm from 'node:vm';
import type { NS } from '@ns';
import { COSTS, type Name } from '../src/on_demand.ts';

/** A server in the fake game, by what `ns` calls say about it. */
export interface FakeServer {
    next?: string[];
    level?: number;
    money?: number;
    security?: number;
    /** Has none of the numbers, like some kinds of server. */
    odd?: boolean;
    /** Takes no files and runs nothing. */
    locked?: boolean;
}

/** What `ns` calls throw once their script is dead. */
class ScriptDeath extends Error {
    override name = 'ScriptDeath';
}

/** A script in the fake game, following the game's rules for `ns` calls. */
class Process {
    host = 'home';
    file = '';
    args: unknown[] = [];
    threads = 1;
    logs: string[] = [];
    /** Every script in the game, by pid. */
    others = new Map<number, Process>();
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
            enableLog: (name: string) => {
                this.enter();
                this.logs.push(`enableLog: Enabled logging for ${name}`);
            },
            clearLog: () => {
                this.enter();
                this.logs = [];
            },
            getScriptLogs: (pid?: number) => {
                this.enter();
                if (pid === undefined) return [...this.logs];
                const other = this.others.get(pid);
                return other && !other.dead ? [...other.logs] : [];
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

/** Starts a script, or says why not. */
type Launch = (
    file: string,
    host: string,
    threads: number,
    args: unknown[],
) => number | string;

/** What `ns.singularity` knows. */
export interface Late {
    access: boolean;
    bitNode: number;
    /** Stops `mcp.js`, like everything else. */
    stopResident: () => void;
    companies: Record<string, number>;
    mults: Record<string, number>;
    /** What the game starts after an install. */
    callback?: string;
    sourceFiles: [number, number][];
    installed: string[];
    waiting: string[];
    factions: Record<
        string,
        { reputation: number; favor?: number; sells?: string[] }
    >;
}

/** The `ns` calls about servers and what runs on them. */
function serverCalls(
    script: Process,
    pid: number,
    servers: Record<string, FakeServer>,
    disks: Map<string, Map<string, string>>,
    launch: Launch,
    sources: Record<string, number>,
    levels: { hacking: number; xp: number },
    late: Late,
) {
    const find = (name: string) => {
        script.enter();
        const server = servers[name];
        if (server) return server;
        throw `RUNTIME ERROR\nx.js@home (PID - 1)\n\ncall: Invalid host: '${name}'\n\nStack:\nx.js:L1@code`;
    };
    const number = (name: string, value: number) => {
        if (find(name).odd) throw 'RUNTIME ERROR\n\ncall: not that kind';
        return value;
    };
    return {
        pid,
        ramOverride: () => 2.35,
        getPlayer: () => {
            script.enter();
            return {
                money: (servers.home?.money ?? 0) + 0.4,
                skills: { hacking: levels.hacking },
                exp: { hacking: levels.xp },
                mults: { ...late.mults },
            };
        },
        getHackingLevel: () => {
            script.enter();
            return levels.hacking;
        },
        getMoneySources: () => {
            script.enter();
            return { sinceInstall: {}, sinceStart: { ...sources } };
        },
        scan: (name: string) => find(name).next ?? [],
        get singularity() {
            // Any of them fails the same way without access.
            const access = () => {
                script.enter();
                if (!late.access) {
                    throw 'API ACCESS ERROR\n\nThis singularity function requires Source-File 4 to run.';
                }
            };
            return {
                getOwnedAugmentations: (purchased: boolean) => {
                    access();
                    return purchased
                        ? [...late.installed, ...late.waiting]
                        : [...late.installed];
                },
                installAugmentations: (callback: string) => {
                    access();
                    if (late.waiting.length === 0) return false;
                    late.installed.push(...late.waiting.splice(0));
                    late.mults.hacking = 1.25;
                    late.callback = callback;
                    for (const [, other] of script.others) other.die();
                    late.stopResident();
                    return true;
                },
                getFactionRep: (name: string) => {
                    access();
                    return late.factions[name]?.reputation ?? 0;
                },
                getCompanyRep: (name: string) => {
                    access();
                    return late.companies[name] ?? 0;
                },
                getFactionFavor: (name: string) => {
                    access();
                    return late.factions[name]?.favor ?? 0;
                },
                getFactionFavorGain: () => {
                    access();
                    return 10.55;
                },
                getCurrentWork: () => {
                    access();
                    return { type: 'CRIME' };
                },
                getAugmentationsFromFaction: (name: string) => {
                    access();
                    return late.factions[name]?.sells ?? [];
                },
                getAugmentationPrice: (name: string) => {
                    access();
                    return name.length * 100;
                },
                getAugmentationRepReq: () => {
                    access();
                    return 500.4;
                },
                getAugmentationPrereq: (name: string) => {
                    access();
                    return name === 'BitWire II' ? ['BitWire'] : [];
                },
                getAugmentationStats: () => {
                    access();
                    return { hacking: 1.05, strength: 1 };
                },
            };
        },
        hasRootAccess: (name: string) => Boolean(find(name)),
        getServerMoneyAvailable: (name: string) =>
            number(name, (servers[name]?.money ?? 0) + 0.4),
        getServerMaxMoney: (name: string) =>
            number(name, name === 'home' ? 0 : 1000),
        getHackTime: (name: string) => number(name, 24_080),
        getGrowTime: (name: string) => number(name, 77_056),
        getWeakenTime: (name: string) => number(name, 96_320),
        getServerSecurityLevel: (name: string) =>
            number(name, servers[name]?.security ?? 5.004),
        getServerMinSecurityLevel: (name: string) => number(name, 1),
        getServerRequiredHackingLevel: (name: string) =>
            number(name, servers[name]?.level ?? 0),
        getServerNumPortsRequired: (name: string) => number(name, 0),
        getServerGrowth: (name: string) => number(name, 10),
        getServerUsedRam: (name: string) =>
            find(name) && (name === 'home' ? 5.95 : 1.7),
        getServerMaxRam: (name: string) => find(name) && 8,
        getResetInfo: () => {
            script.enter();
            return {
                currentNode: late.bitNode,
                ownedSF: new Map(late.sourceFiles),
            };
        },
        ps: (name: string) => {
            find(name);
            return [...script.others]
                .filter(([, { host, dead }]) => host === name && !dead)
                .map(([id, { file, args, threads }]) => ({
                    pid: id,
                    filename: file,
                    args,
                    threads,
                    temporary: true,
                }));
        },
        isRunning: (id: number) => {
            script.enter();
            return script.others.get(id)?.dead === false;
        },
        getRecentScripts: () => {
            script.enter();
            return [...script.others]
                .filter(([, { dead }]) => dead)
                .map(([id, { file, host, args, logs }]) => ({
                    pid: id,
                    filename: file,
                    server: host,
                    args,
                    logs,
                }));
        },
        scp: (files: string[], to: string, from: string) => {
            if (find(to).locked) {
                script.logs.push('scp: no root access');
                return false;
            }
            for (const file of files) {
                const text = disks.get(from)?.get(file) ?? '';
                if (!disks.has(to)) disks.set(to, new Map());
                disks.get(to)?.set(file, text);
            }
            return true;
        },
        exec: (
            file: string,
            host: string,
            threads: number,
            ...args: unknown[]
        ) => {
            find(host);
            const result = launch(file, host, threads, args);
            if (typeof result === 'number') return result;
            script.logs.push(`exec: ${result}`);
            return 0;
        },
    };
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
 * @param servers - What the scripts it starts can see
 * @returns The game, with `ns` as `mcp.js` sees it
 */
export function fakeGame(
    freeGb = 100,
    self = 'mcp/mcp.js',
    args: unknown[] = [],
    servers: Record<string, FakeServer> = {},
) {
    const resident = new Process();
    const scripts = new Map<number, Process>();
    resident.others = scripts;
    const files = new Map([[self, 'our own code']]);
    /** The files on every server. */
    const disks = new Map([['home', files]]);
    const started: unknown[][] = [];
    /** Money by where it came from. */
    const sources: Record<string, number> = {};
    const levels = { hacking: 10, xp: 0 };
    const late: Late = {
        access: true,
        bitNode: 1,
        stopResident: () => resident.die(),
        companies: {},
        mults: { hacking: 1, strength: 1 },
        sourceFiles: [],
        installed: [],
        waiting: [],
        factions: {},
    };
    /** Can change, like when the player kills something. */
    const free = { gb: freeGb };
    const claims: number[] = [];
    /** What the player has been asked, and how to answer. */
    const prompts: { text: string; resolve: (yes: boolean) => void }[] = [];
    let ram = 2.1;
    /** What `mcp.js` has used, which the game never forgets. */
    const used = new Map<string, number>();
    const pay = (name: string, gb: number) => {
        resident.enter();
        used.set(name, gb);
        const total = [...used.values()].reduce((sum, cost) => sum + cost, 2.1);
        if (total > ram + 0.001) throw 'RAM USAGE ERROR';
    };

    const launch: Launch = (file, host, threads, args) => {
        const text = disks.get(host)?.get(file) ?? '';
        if (host === 'home' && free.gb < 1.6) {
            return 'This script requires 1.60GB of RAM.';
        }
        if (text.includes('TOO BIG')) {
            return 'This script requires 26.60GB of RAM.';
        }
        const column = syntaxErrorColumn(text);
        if (column !== undefined) {
            return `Syntax error. Error location: Line 1, Column: ${column}. Error message: Unexpected token (1:${column}).`;
        }
        const pid = scripts.size + 1;
        const script = new Process();
        Object.assign(script, { host, file, threads, args, others: scripts });
        scripts.set(pid, script);
        started.push([file, ...args]);
        const end = () => script.die();
        // Named like the game names it, so that stacks look the same.
        const named = `${text}\n//# sourceURL=${host}/${file}`;
        import(`data:text/javascript,${encodeURIComponent(named)}`)
            .then((module) =>
                module.main({
                    ...script.base(args),
                    ...serverCalls(
                        script,
                        pid,
                        servers,
                        disks,
                        launch,
                        sources,
                        levels,
                        late,
                    ),
                }),
            )
            .then(end, end);
        return pid;
    };

    const looking = serverCalls(
        resident,
        0,
        servers,
        disks,
        launch,
        sources,
        levels,
        late,
    );
    /** The same calls, but `mcp.js` has to have paid for them. */
    const paid = Object.fromEntries(
        Object.entries(looking)
            .filter(([name]) => COSTS.has(name as Name))
            .map(([name, call]) => [
                name,
                (...given: unknown[]) => {
                    pay(name, COSTS.get(name as Name) ?? 0);
                    return (call as (...given: unknown[]) => unknown)(...given);
                },
            ]),
    );

    const ns = {
        ...paid,
        ...resident.base(args),
        getScriptName: () => {
            resident.enter();
            return self;
        },
        read: (file: string) => {
            resident.enter();
            return files.get(file) ?? '';
        },
        // The one async call that others may overlap.
        prompt: (text: string) => {
            resident.enter();
            return new Promise<boolean>((resolve) =>
                prompts.push({ text, resolve }),
            );
        },
        getPlayer: () => {
            resident.enter();
            const factions = Object.keys(late.factions);
            const { mults } = late;
            return {
                skills: {},
                exp: { hacking: 0 },
                money: 1,
                factions,
                mults: { ...mults },
            };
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
        run: (
            file: string,
            options: { threads?: number },
            ...args: unknown[]
        ) => {
            pay('run', 1);
            const { threads = 1 } = options;
            const result = launch(file, 'home', threads, args);
            if (typeof result === 'number') return result;
            resident.logs.push(`run: ${result}`);
            return 0;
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
        prompts,
        files,
        disks,
        started,
        sources,
        levels,
        late,
        free,
    };
}
