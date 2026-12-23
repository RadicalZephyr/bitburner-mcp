import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createWaitUntil } from '../src/tools/wait_until.ts';
import { fakeGame, type FakeServer } from './fake_game.ts';

interface Waited {
    happened: string[];
    waitedSeconds: number;
    now: Record<string, number>;
}

function start() {
    const servers: Record<string, FakeServer> = {
        home: { money: 100 },
        near: { money: 70, security: 9 },
    };
    const game = fakeGame(100, 'mcp/mcp.js', [], servers);
    const { ns } = game;
    const queue = createQueue();
    const scripts = createScripts(ns, createOnDemand(ns));
    const tool = createWaitUntil(createRunner(ns, queue, scripts, 500));
    const wait = async (args: object, signal?: AbortSignal) =>
        (await tool({ ...args }, signal)) as Waited;
    /** Start a script that ends after a while. */
    const launch = (ms: number) => {
        const code = `export async function main(ns) { await ns.sleep(${ms}); }`;
        game.files.set('x.js', code);
        return queue(() => scripts.start('x.js', []));
    };
    return { game, servers, wait, launch };
}

test('answers at once when a condition is already met', async () => {
    const { wait } = start();

    assert.deepEqual(await wait({ cash_above: 100, hacking_above: 999 }), {
        happened: ['cash_above'],
        waitedSeconds: 0,
        now: { cash: 100, hacking: 10 },
    });
});

test('any condition wakes it', async () => {
    const { game, servers, wait, launch } = start();
    const pid = await launch(300);
    const all = await Promise.all([
        wait({ cash_above: 500 }),
        wait({ hacking_above: 20 }),
        wait({ host: 'near', money_above: 500, security_below: 1 }),
        wait({ host: 'near', money_above: 9999, security_below: 5 }),
        wait({ pid_ends: pid, cash_above: 1e9 }),
        sleep(200).then(() => {
            servers.home!.money = 500;
            servers.near!.money = 500;
            servers.near!.security = 5;
            game.levels.hacking = 20;
        }),
    ]);

    assert.deepEqual(
        all.slice(0, 5).map((result) => (result as Waited).happened),
        [
            ['cash_above'],
            ['hacking_above'],
            ['money_above'],
            ['security_below'],
            ['pid_ends'],
        ],
    );
    assert.equal((all[3] as Waited).now.security, 5);
});

test('running out of time is an answer too', async () => {
    const { wait } = start();

    const result = await wait({ cash_above: 1e9, max_minutes: 0.01 });

    assert.deepEqual(result.happened, []);
    assert.equal(result.now.cash, 100);
});

test('refuses what could never happen, without waiting', async () => {
    const { wait, launch } = start();
    const began = Date.now();

    for (const [args, problem] of [
        [{}, /nothing to wait for/],
        [{ max_minutes: 1 }, /nothing to wait for/],
        [{ host: 'near' }, /`host` goes with/],
        [{ money_above: 1 }, /`host` goes with/],
        [{ host: 'nope', money_above: 1 }, /Invalid host: 'nope'/],
        [{ pid_ends: 999 }, /No script with pid 999/],
    ] as const) {
        await assert.rejects(wait(args), problem);
    }
    assert.ok(Date.now() - began < 1000);

    const ended = await launch(0);
    await sleep(50);
    const result = await wait({ pid_ends: ended });
    assert.deepEqual(result.happened, ['pid_ends']);
});

test('stops the script when the call is cancelled', async () => {
    const { game, wait } = start();
    const cancel = new AbortController();

    const ended = assert.rejects(
        wait({ cash_above: 1e9 }, cancel.signal),
        /killed/,
    );
    await sleep(50);
    assert.equal(game.scripts.get(1)?.dead, false);
    cancel.abort();

    await ended;
    assert.equal(game.scripts.get(1)?.dead, true);
    await assert.rejects(wait({ cash_above: 1e9 }, cancel.signal), /cancelled/);
    assert.equal(game.scripts.size, 1);
});

test('waits for reputation with a faction', async () => {
    const { game, wait } = start();
    game.late.factions.CyberSec = { reputation: 10 };
    setTimeout(() => (game.late.factions.CyberSec!.reputation = 100.4), 100);

    const { happened, now } = await wait({
        faction: 'CyberSec',
        reputation_above: 100,
    });

    assert.deepEqual(happened, ['reputation_above']);
    assert.equal(now.reputation, 100);
});

test('wants a faction and its reputation together, and access', async () => {
    const { game, wait } = start();

    for (const args of [{ faction: 'CyberSec' }, { reputation_above: 1 }]) {
        await assert.rejects(wait(args), /go together/);
    }
    game.late.access = false;
    await assert.rejects(
        wait({ faction: 'CyberSec', reputation_above: 1 }),
        /only lets scripts see this in BitNode 4.*`screen`/s,
    );
});
