import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import type { NS } from '@ns';
import { reachedLateGame } from '../src/late_game.ts';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { fakeGame } from './fake_game.ts';

const FILE = 'mcp/late_game.json';

function start(homeRam: number, seen = false, game = fakeGame()) {
    const ns = new Proxy(game.ns, {
        get: (target, name) =>
            name === 'getServerMaxRam'
                ? () => homeRam
                : Reflect.get(target, name),
    }) as NS;
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const runner = createRunner(ns, queue, createScripts(ns, onDemand), 500);
    let reached = false;
    reachedLateGame(ns, queue, runner, onDemand, seen, 30).then(
        () => (reached = true),
        () => undefined,
    );
    return { game, onDemand, reached: () => reached };
}

test('asks the game, and remembers a yes', async () => {
    for (const [bitNode, sourceFiles] of [
        [4, []],
        [1, [[1, 1]]],
    ] as [number, [number, number][]][]) {
        const game = fakeGame();
        Object.assign(game.late, { bitNode, sourceFiles });
        const first = start(32, false, game);
        await pause(100);
        assert.equal(first.reached(), true);
        assert.ok(game.files.has(FILE));

        const ran = game.started.length;
        const second = start(32, false, game);
        await pause(100);
        assert.equal(second.reached(), true);
        assert.equal(game.started.length, ran);
    }
});

test('says nothing about someone in their first BitNode', async () => {
    const { game, reached } = start(64);
    await pause(100);

    assert.equal(reached(), false);
    assert.equal(game.started.length, 1);
    assert.equal(game.files.has(FILE), false);
});

test('starts nothing on the small home of a new player', async () => {
    const { game, onDemand, reached } = start(8);
    await pause(100);

    assert.equal(reached(), false);
    assert.equal(game.started.length, 0);
    assert.equal(onDemand.has('run'), false);
});

test('believes the bridge without asking', async () => {
    const { game, reached } = start(8, true);
    await pause(50);

    assert.equal(reached(), true);
    assert.equal(game.started.length, 0);
    assert.ok(game.files.has(FILE));
});

test('asks again when home was full', async () => {
    const game = fakeGame(0.5);
    game.late.bitNode = 4;
    const { reached } = start(32, false, game);
    await pause(60);
    assert.equal(reached(), false);

    game.free.gb = 100;
    await pause(150);

    assert.equal(reached(), true);
});
