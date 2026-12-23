import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createStopScript } from '../src/tools/stop_script.ts';
import { fakeGame, type FakeServer } from './fake_game.ts';

const SERVERS: Record<string, FakeServer> = {
    home: { next: ['near'] },
    near: { next: ['home', 'far'] },
    far: { next: ['near'] },
};

interface Stopped {
    stopped: number;
    copies?: { host: string; pid: number; log: string[] }[];
    waitedSeconds?: number;
    timeRanOut?: string;
}

const STAYS = `export async function main(ns) { ns.print('hello'); await ns.sleep(1e6); }`;

function start() {
    const game = fakeGame(100, 'mcp/mcp.js', [], SERVERS);
    const { ns } = game;
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts, 2000);
    const tool = createStopScript(ns, queue, scripts, onDemand);
    const stop = async (args: object, signal?: AbortSignal) =>
        (await tool({ ...args }, signal)) as Stopped;
    game.files.set('x.js', STAYS);
    /** Start `x.js` this often on a server. */
    const launch = async (host: string, copies = 1) => {
        await runner(
            'mcp/launch.js',
            `if ('${host}' !== 'home') ns.scp(['x.js'], '${host}', 'home');
            for (let i = 0; i < ${copies}; i++) ns.exec('x.js', '${host}', 1, i);
            await ns.sleep(10);`,
        );
    };
    const isThere = (host: string, path = 'x.js') =>
        queue(() =>
            onDemand
                .use('ps')(host)
                .some(({ filename }) => filename === path),
        );
    /** Start a script that ends after a while. */
    const busy = (ms: number) => {
        game.files.set(
            'busy.js',
            `export async function main(ns) { await ns.sleep(${ms}); }`,
        );
        return queue(() => scripts.start('busy.js', []));
    };
    return { game, stop, launch, isThere, busy };
}

test('stops every copy on one server, and keeps the end of its log', async () => {
    const { stop, launch, isThere } = start();
    await launch('home', 2);
    await launch('near');

    const { stopped, copies, ...rest } = await stop({ path: 'x.js' });

    assert.equal(stopped, 2);
    assert.deepEqual(
        copies?.map(({ host, log }) => [host, log]),
        [
            ['home', ['hello']],
            ['home', ['hello']],
        ],
    );
    assert.deepEqual(rest, {});
    assert.equal(await isThere('home'), false);
    assert.equal(await isThere('near'), true);

    assert.equal((await stop({ path: '/x.js', host: 'near' })).stopped, 1);
    assert.equal(await isThere('near'), false);
});

test('stops it everywhere, and only counts many copies', async () => {
    const { stop, launch, isThere } = start();
    await launch('home');
    await launch('far', 5);

    assert.deepEqual(await stop({ path: 'x.js', everywhere: true }), {
        stopped: 6,
    });
    assert.equal(await isThere('home'), false);
    assert.equal(await isThere('far'), false);
});

test('says when there was nothing to stop', async () => {
    const { stop } = start();

    assert.deepEqual(await stop({ path: 'never.js' }), {
        stopped: 0,
        copies: [],
    });
});

test('needs no room for a script', async () => {
    const { game, stop, launch } = start();
    await launch('home');
    await stop({ path: 'never.js', after: 'never.js' });
    const before = game.started.length;
    game.free.gb = 0;

    assert.equal((await stop({ path: 'x.js', after: 'y.js' })).stopped, 1);
    assert.equal(game.started.length, before);
});

test('waits until another script is not running', async () => {
    const { stop, launch, isThere, busy } = start();
    await launch('home');
    await busy(150);

    const stopping = stop({ path: 'x.js', after: 'busy.js' });
    await sleep(60);
    assert.equal(await isThere('home'), true);

    const { stopped, waitedSeconds } = await stopping;
    assert.equal(stopped, 1);
    assert.equal(waitedSeconds, 0);
    assert.equal(await isThere('home', 'busy.js'), false);
});

test('goes on waiting when the other script starts again', async () => {
    const { stop, launch, isThere, busy } = start();
    await launch('home');
    await busy(100);
    // Before the first one ends, so there's no gap.
    setTimeout(() => void busy(150), 50);

    const stopping = stop({ path: 'x.js', after: 'busy.js' });
    await sleep(140);
    assert.equal(await isThere('home'), true);

    assert.equal((await stopping).stopped, 1);
});

test('stops nothing when the time runs out', async () => {
    const { stop, launch, isThere, busy } = start();
    await launch('home');
    await busy(1e6);

    const result = await stop({
        path: 'x.js',
        after: 'busy.js',
        max_minutes: 0.001,
    });

    assert.equal(result.stopped, 0);
    assert.match(result.timeRanOut ?? '', /busy\.js was still running/);
    assert.equal(await isThere('home'), true);
});

test('stops nothing after the call is cancelled', async () => {
    const { stop, launch, isThere, busy } = start();
    await launch('home');
    await busy(80);
    const cancel = new AbortController();

    const stopping = stop({ path: 'x.js', after: 'busy.js' }, cancel.signal);
    cancel.abort();

    await assert.rejects(stopping, /cancelled/);
    await sleep(120);
    assert.equal(await isThere('home'), true);
});

test('refuses what makes no sense', async () => {
    const { stop } = start();

    await assert.rejects(stop({ path: 'mcp/mcp.js' }), /cut you off/);
    await assert.rejects(stop({ path: '/mcp/mcp.js' }), /cut you off/);
    await assert.rejects(
        stop({ path: 'x.js', host: 'near', everywhere: true }),
        /not both/,
    );
    await assert.rejects(stop({ path: 'x.js', host: 'nope' }), /Invalid host/);
});
