import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Ending } from '../src/connection.ts';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createScripts } from '../src/scripts.ts';
import { createUpdater } from '../src/updater.ts';
import { fakeGame } from './fake_game.ts';

/** A script that stays up, as a new `mcp.js` would. */
const NEW = 'export async function main(ns) { await ns.sleep(1e6); }';
const OURS = 'our own code';

function start(game = fakeGame()) {
    const { ns } = game;
    const times = { start: 100, retry: 50 };
    const updater = createUpdater(
        ns,
        createQueue(),
        createScripts(ns, createOnDemand(ns)),
        times,
    );
    const failures: string[] = [];
    /** Update on a new connection. */
    const update = (version = 'new', script = NEW) => {
        const { promise, resolve } = Promise.withResolvers<Ending>();
        const done = updater({ version, script }, promise, (message) =>
            failures.push(message),
        );
        return { done, end: resolve };
    };
    return { game, update, failures };
}

test('starts the new script from our own file, with our arguments', async () => {
    const game = fakeGame(100, 'elsewhere/mine.js', ['ws://localhost:1']);
    const { update, failures } = start(game);

    const { done, end } = update();
    await sleep(20);
    end('replaced');
    await done;

    assert.deepEqual(game.started, [['elsewhere/mine.js', 'ws://localhost:1']]);
    assert.equal(game.files.get('elsewhere/mine.js'), NEW);
    assert.equal(game.scripts.get(1)?.dead, false);
    assert.deepEqual(failures, []);
});

test('keeps trying while there is too little RAM', async () => {
    const game = fakeGame(1);
    const { update, failures } = start(game);

    const { done, end } = update();
    await sleep(80);
    assert.ok(failures.length >= 2, String(failures.length));
    assert.match(failures[0]!, /isn't enough free RAM/);
    assert.equal(game.files.get('mcp/mcp.js'), OURS);

    game.free.gb = 100;
    await sleep(60);
    end('replaced');
    await done;
    assert.equal(game.started.length, 1);
    assert.equal(game.files.get('mcp/mcp.js'), NEW);
});

test('puts our file back when the new script does not start', async () => {
    const { game, update, failures } = start();

    const { done, end } = update('new', '"TOO BIG"');
    await sleep(20);

    assert.match(failures[0]!, /26\.60GB/);
    assert.equal(game.files.get('mcp/mcp.js'), OURS);
    end('closed');
    await done;
});

test('gives up on a version that never connects, but not on the next', async () => {
    const { game, update, failures } = start();

    await update('broken').done;
    assert.deepEqual(failures, [
        'Version broken started, but it never connected.',
    ]);
    assert.equal(game.scripts.get(1)?.dead, true);
    assert.equal(game.files.get('mcp/mcp.js'), OURS);

    await update('broken').done;
    assert.equal(failures.length, 2);
    assert.equal(game.started.length, 1);

    const { done, end } = update('fixed');
    await sleep(20);
    end('replaced');
    await done;
    assert.equal(game.started.length, 2);
});

test('undoes an update when the MCP server goes away, and can redo it', async () => {
    const { game, update, failures } = start();

    const first = update();
    await sleep(20);
    first.end('closed');
    await first.done;
    assert.equal(game.scripts.get(1)?.dead, true);
    assert.equal(game.files.get('mcp/mcp.js'), OURS);
    assert.deepEqual(failures, []);

    const second = update();
    await sleep(20);
    second.end('replaced');
    await second.done;
    assert.equal(game.started.length, 2);
});
