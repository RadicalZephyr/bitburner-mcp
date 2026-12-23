import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createServers } from '../src/tools/servers.ts';
import { fakeGame, type FakeServer } from './fake_game.ts';

const SERVERS: Record<string, FakeServer> = {
    home: { next: ['near', 'odd'], level: 1 },
    near: { next: ['home', 'far'], level: 50, money: 70 },
    far: { next: ['near'], level: 5 },
    odd: { next: ['home'], odd: true },
};

function start(freeGb = 100) {
    const game = fakeGame(freeGb, 'mcp/mcp.js', [], SERVERS);
    const { ns } = game;
    const onDemand = createOnDemand(ns);
    const queue = createQueue();
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts, 200);
    const servers = createServers(ns, queue, runner, onDemand);
    const look = async (args = {}) => servers(args);
    return { game, runner, onDemand, look };
}

test('says how the servers it is asked for are doing', async () => {
    const { look } = start();

    assert.deepEqual(await look({ hosts: ['near'] }), [
        {
            host: 'near',
            root: true,
            money: 70,
            maxMoney: 1000,
            security: 5,
            minSecurity: 1,
            hackSeconds: 24.1,
            growSeconds: 77.1,
            weakenSeconds: 96.3,
            usedRam: 1.7,
            maxRam: 8,
            scripts: [],
        },
    ]);
});

test('shows running scripts on home, but not itself or its RAM', async () => {
    const { runner, onDemand, look } = start();
    onDemand.claim('run', 'kill');
    const other = runner('mcp/other.js', 'await ns.sleep(50);');

    const [home] = (await look({ hosts: ['home'] })) as {
        usedRam: number;
        scripts: {
            pid: number;
            filename: string;
            args: unknown[];
            threads: number;
        }[];
    }[];

    assert.equal(home?.usedRam, 3.6);
    assert.equal(home?.scripts.length, 1);
    assert.equal(home?.scripts[0]?.pid, 1);
    assert.equal(home?.scripts[0]?.filename, 'mcp/other.js');
    assert.equal(home?.scripts[0]?.args.length, 1);
    assert.equal(home?.scripts[0]?.threads, 1);
    await other;
});

test('names a server that is not there, and still does the others', async () => {
    const { look } = start();

    const result = await look({ hosts: ['nope', 'near'] });

    const [nope, near] = result as { host: string; error?: string }[];
    assert.deepEqual(nope, {
        host: 'nope',
        error: "call: Invalid host: 'nope'",
    });
    assert.equal(near?.host, 'near');
    assert.equal(near?.error, undefined);
});

test('leaves out what a kind of server does not have', async () => {
    const { look } = start();

    const [odd] = (await look({ hosts: ['odd'] })) as Record<string, unknown>[];

    assert.equal(odd?.money, null);
    assert.equal(odd?.maxRam, 8);
    assert.equal(odd?.error, undefined);
});

test('finds every server once, easiest first', async () => {
    const { look } = start();

    for (const args of [{}, { hosts: [] }]) {
        const { columns, rows } = (await look(args)) as {
            columns: string[];
            rows: unknown[][];
        };
        assert.deepEqual(
            rows.map(([host, from]) => [host, from]),
            [
                ['odd', 'home'],
                ['home', null],
                ['far', 'near'],
                ['near', 'home'],
            ],
        );
        for (const row of rows) assert.equal(row.length, columns.length);
        assert.equal(rows[3]?.[columns.indexOf('hackingLevel')], 50);
        assert.equal(rows[0]?.[columns.indexOf('hackingLevel')], null);
    }
});

test('mcp.js pays for what it looks at, once', async () => {
    const { game, look } = start();

    for (let i = 0; i < 2; i++) {
        await look({ hosts: ['near'] });
        await look();
        await look({ summary: true });
    }

    // Less than the 3.6GB that starting scripts would take it to.
    const claims = game.claims.map((gb) => Number(gb.toFixed(2)));
    assert.deepEqual(claims, [3, 3.5]);
});

test('adds up RAM and threads, without our own scripts', async () => {
    const { game, runner, look } = start();
    const stays = 'export async function main(ns) { await ns.sleep(1e6); }';
    game.files.set('grow.js', stays);
    await runner(
        'mcp/launch.js',
        `ns.scp(['grow.js'], 'near', 'home');
        ns.scp(['grow.js'], 'far', 'home');
        ns.exec('grow.js', 'near', 3, 'n00dles', 1);
        ns.exec('grow.js', 'far', 4, 'n00dles', 2);
        ns.exec('grow.js', 'far', 5, 'joesguns');
        ns.exec('grow.js', 'home', 1);`,
    );

    // The fake home uses 5.95GB with our script's 2.35GB, and the rest 1.7GB.
    assert.deepEqual(await look({ summary: true }), {
        servers: 4,
        maxRam: 32,
        usedRam: 8.7,
        columns: ['script', 'firstArg', 'threads', 'onServers'],
        rows: [
            ['grow.js', 'n00dles', 7, 2],
            ['grow.js', 'joesguns', 5, 1],
            ['grow.js', null, 1, 1],
        ],
        rowsLeftOut: 0,
    });
    const near = await look({ summary: true, hosts: ['near'] });
    assert.deepEqual((near as { rows: unknown }).rows, [
        ['grow.js', 'n00dles', 3, 1],
    ]);
});

test('looks from mcp.js until starting scripts is paid for', async () => {
    const { game, onDemand, look } = start();

    const [before] = (await look({ hosts: ['near'] })) as { host: string }[];
    assert.equal(before?.host, 'near');
    assert.deepEqual(game.started, []);

    onDemand.claim('run', 'kill');
    assert.deepEqual(await look({ hosts: ['near'] }), [before]);
    assert.equal(game.started.length, 1);
});

test('looks from mcp.js when there is no room for a script', async () => {
    const { game, onDemand, look } = start();
    onDemand.claim('run', 'kill');
    game.free.gb = 1;

    const [near] = (await look({ hosts: ['near'] })) as { host: string }[];
    assert.equal(near?.host, 'near');
});

test('still says what is running when there is room for little more', async () => {
    const { look } = start(0.5);

    const [near] = (await look({ hosts: ['near'] })) as {
        money?: number;
        scripts: unknown[];
        leftOut: string;
    }[];

    assert.deepEqual(near?.scripts, []);
    assert.equal(near?.money, undefined);
    assert.match(near?.leftOut ?? '', /no free RAM/);
});

test('says what to do when home has no room at all', async () => {
    const { look } = start(0.2);

    await assert.rejects(look({ hosts: ['near'] }), /0\.35GB more.*`kill`/s);
});

test('has no times for a server without money', async () => {
    const { look } = start();

    const [home] = (await look({ hosts: ['home'] })) as object[];

    assert.ok(home && 'maxMoney' in home);
    assert.ok(!('hackSeconds' in home) && !('weakenSeconds' in home));
});

test('says how much of home is ours and how much is left', async () => {
    const { look } = start();

    const [near, home] = (await look({ hosts: ['near', 'home'] })) as {
        freeRam?: number;
        usedByMcp?: number;
    }[];

    assert.equal(home?.freeRam, 2.05);
    assert.equal(home?.usedByMcp, 3);
    assert.equal(near?.freeRam, undefined);
});

test('adds up many copies of a script, and lists the rest', async () => {
    const { game, runner, look } = start();
    game.files.set(
        'work.js',
        'export async function main(ns) { await ns.sleep(1e6); }',
    );
    await runner(
        'mcp/launch.js',
        `ns.scp(['work.js'], 'near', 'home');
        for (let i = 0; i < 6; i++) ns.exec('work.js', 'near', 2, 'far', i);
        ns.exec('work.js', 'near', 3, 'odd');`,
    );

    const [near] = (await look({ hosts: ['near'] })) as {
        scripts: Record<string, unknown>[];
    }[];

    const [one, many, ...rest] = near?.scripts ?? [];
    assert.deepEqual(rest, []);
    assert.equal(typeof one?.pid, 'number');
    assert.deepEqual(one?.args, ['odd']);
    assert.deepEqual(many, {
        filename: 'work.js',
        firstArg: 'far',
        copies: 6,
        threads: 12,
    });
});

test('says how many rows of scripts it leaves out', async () => {
    const { game, runner, look } = start();
    game.files.set(
        'work.js',
        'export async function main(ns) { await ns.sleep(1e6); }',
    );
    await runner(
        'mcp/launch.js',
        `ns.scp(['work.js'], 'near', 'home');
        for (let i = 0; i < 53; i++) ns.exec('work.js', 'near', 1, i);`,
    );

    const [near] = (await look({ hosts: ['near'] })) as {
        scripts: unknown[];
        scriptRowsLeftOut?: number;
    }[];

    assert.equal(near?.scripts.length, 50);
    assert.equal(near?.scriptRowsLeftOut, 3);
});
