import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { player } from '../src/tools/player.ts';
import { createWatch } from '../src/tools/watch.ts';
import { fakeGame, type FakeServer } from './fake_game.ts';

interface Watched {
    columns: string[];
    rows: (number | null)[][];
    income: Record<string, { total: number; perSecond: number }>;
    hackingXp: { total: number; perSecond: number };
}

function start() {
    const servers: Record<string, FakeServer> = {
        home: { money: 100 },
        near: { money: 70 },
        odd: { odd: true },
    };
    const game = fakeGame(100, 'mcp/mcp.js', [], servers);
    const { ns } = game;
    const queue = createQueue();
    const scripts = createScripts(ns, createOnDemand(ns));
    // Shorter than the watching, which has to get time of its own.
    const runner = createRunner(ns, queue, scripts, 150);
    const tool = createWatch(runner);
    const watch = async (args: object) => (await tool({ ...args })) as Watched;
    return { game, servers, queue, watch };
}

test('takes samples on time, with one at each end', async () => {
    const { servers, watch } = start();

    const watching = watch({
        hosts: ['near', 'odd'],
        seconds: 0.5,
        every: 0.2,
    });
    await sleep(300);
    servers.near!.money = 90;
    const { columns, rows } = await watching;

    assert.deepEqual(columns, [
        'second',
        'cash',
        'hacking',
        'near money',
        'near security',
        'odd money',
        'odd security',
    ]);
    assert.equal(rows.length, 4);
    for (const [index, second] of [0, 0.2, 0.4, 0.5].entries()) {
        const off = Math.abs(Number(rows[index]?.[0]) - second);
        assert.ok(off < 0.11, `${rows[index]?.[0]} should be ${second}`);
    }
    assert.deepEqual(rows[0]?.slice(1), [100, 10, 70, 5, null, null]);
    assert.deepEqual(rows[3]?.slice(1), [100, 10, 90, 5, null, null]);
});

test('says what was made and spent, and names nothing else', async () => {
    const { game, watch } = start();
    Object.assign(game.sources, { hacking: 500, servers: -50, sleeves: 0 });

    const watching = watch({ seconds: 0.4, every: 5 });
    await sleep(150);
    Object.assign(game.sources, { hacking: 1500, servers: -350, total: 700 });
    const { income, rows } = await watching;

    assert.deepEqual(Object.keys(income), ['hacking', 'servers']);
    assert.equal(income.hacking?.total, 1000);
    assert.equal(income.servers?.total, -300);
    const rate = income.hacking?.perSecond ?? 0;
    // 1000 in 0.4 seconds, but timers can be off either way.
    assert.ok(rate > 1500 && rate < 2700, String(rate));
    assert.equal(rows.length, 2);
});

test('says how much hacking XP was gained', async () => {
    const { game, watch } = start();

    const watching = watch({ seconds: 0.4, every: 5 });
    await sleep(150);
    game.levels.hacking = 12;
    game.levels.xp += 1000;
    const { hackingXp, rows } = await watching;

    assert.equal(hackingXp.total, 1000);
    // Timers can be off either way.
    const rate = hackingXp.perSecond;
    assert.ok(rate > 1500 && rate < 2700, String(rate));
    assert.deepEqual(
        rows.map((row) => row[2]),
        [10, 12],
    );
});

test('complains about an unknown server before waiting', async () => {
    const { watch } = start();
    const began = Date.now();

    await assert.rejects(
        watch({ hosts: ['near', 'nope'], seconds: 5 }),
        /Invalid host: 'nope'/,
    );

    assert.ok(Date.now() - began < 1000);
});

test('never takes more samples than fit in a table', async () => {
    const { watch } = start();

    const { rows } = await watch({ seconds: 0.3, every: 0 });

    assert.ok(rows.length <= 62, String(rows.length));
});

test('other tools answer in the meantime', async () => {
    const { game, queue, watch } = start();
    let finished = false;

    const watching = watch({ seconds: 0.3 }).then(() => (finished = true));
    await sleep(50);
    await queue(() => player(game.ns));

    assert.equal(finished, false);
    await watching;
});

test('ends when mcp.js does', async () => {
    const { game, watch } = start();

    const ended = assert.rejects(watch({ seconds: 5 }), /killed/);
    await sleep(50);
    game.resident.die();

    await ended;
});
