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
    const scripts = createScripts(ns, createOnDemand(ns));
    const runner = createRunner(ns, createQueue(), scripts, 200);
    const servers = createServers(runner);
    return { game, runner, look: async (args = {}) => servers(args) };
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
            usedRam: 1.7,
            maxRam: 8,
            scripts: [],
        },
    ]);
});

test('shows running scripts on home, but not itself or its RAM', async () => {
    const { runner, look } = start();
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

test('mcp.js only pays for starting scripts', async () => {
    const { game, look } = start();

    await look();
    await look({ hosts: ['near'] });

    assert.deepEqual(game.claims, [3.6]);
});

test('explains when there is too little RAM', async () => {
    const { look } = start(1);

    await assert.rejects(look(), /isn't enough free RAM/);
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
