import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createScriptLog } from '../src/tools/script_log.ts';
import { fakeGame } from './fake_game.ts';

function start(freeGb = 100) {
    const game = fakeGame(freeGb, 'mcp/mcp.js', [], { home: { next: [] } });
    const { ns } = game;
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts, 2000);
    const howItEnded = async (pid: number) => ({ error: `about ${pid}` });
    const tool = createScriptLog(ns, queue, runner, onDemand, howItEnded);
    /** Start a script, and give it time to print. */
    const launch = async (body: string, name = 'x.js') => {
        const code = `export async function main(ns) { ${body} }`;
        game.files.set(name, code);
        const pid = await queue(() => scripts.start(name, []));
        await new Promise((resolve) => setTimeout(resolve, 20));
        return pid;
    };
    return { game, launch, log: async (args: object) => tool({ ...args }) };
}

const PRINTS = 'for (let i = 1; i <= 60; i++) ns.print(`line ${i}`);';

test('reads a running script, without starting one of our own', async () => {
    const { game, launch, log } = start();
    const pid = await launch(`${PRINTS} await ns.sleep(1e6);`);
    const before = game.started.length;

    const all = (await log({ pid })) as { running: boolean; log: string[] };
    assert.equal(all.running, true);
    assert.equal(all.log.length, 50);
    assert.equal(all.log.at(-1), 'line 60');

    assert.deepEqual(await log({ pid, lines: 2 }), {
        running: true,
        log: ['line 59', 'line 60'],
    });
    assert.equal(game.started.length, before);
});

test('reads a script that has ended', async () => {
    const { launch, log } = start();
    const pid = await launch(PRINTS);

    assert.deepEqual(await log({ pid, lines: 1 }), {
        running: false,
        log: ['line 60'],
        error: `about ${pid}`,
    });
});

test('tells a quiet script from one that is not there', async () => {
    const { launch, log } = start();
    const quiet = await launch('await ns.sleep(1e6);');
    const ended = await launch('');

    assert.deepEqual(await log({ pid: quiet }), { running: true, log: [] });
    assert.deepEqual(await log({ pid: ended }), {
        running: false,
        log: [],
        error: `about ${ended}`,
    });
    await assert.rejects(
        log({ pid: 999 }),
        /doesn't know a script with pid 999/,
    );
});

test('finds scripts by path, running or not', async () => {
    const { launch, log } = start();
    await launch(`ns.print('old'); await ns.sleep(1e6);`);
    const pid = await launch(`${PRINTS} await ns.sleep(1e6);`);
    const ended = await launch(`ns.print('done');`, 'y.js');

    assert.deepEqual(
        await log({ paths: ['x.js', 'y.js', 'never.js'], lines: 1 }),
        [
            {
                path: 'x.js',
                running: true,
                pid,
                args: [],
                copies: 2,
                log: ['line 60'],
            },
            {
                path: 'y.js',
                running: false,
                pid: ended,
                args: [],
                log: ['done'],
                error: `about ${ended}`,
            },
            { path: 'never.js', running: false },
        ],
    );
});

test('finds running scripts without starting one of our own', async () => {
    const { game, launch, log } = start();
    await launch('await ns.sleep(1e6);');
    const before = game.started.length;

    const [quiet] = (await log({ paths: ['x.js'] })) as { log: string[] }[];

    assert.deepEqual(quiet?.log, []);
    assert.equal(game.started.length, before);
});

test('still reads running scripts when home is full', async () => {
    const { game, launch, log } = start();
    await launch(`ns.print('here'); await ns.sleep(1e6);`);
    await log({ paths: ['x.js'] });
    game.free.gb = 0;

    const [here, gone] = (await log({ paths: ['x.js', 'gone.js'] })) as {
        log?: string[];
        leftOut?: string;
    }[];

    assert.deepEqual(here?.log, ['here']);
    assert.match(gone?.leftOut ?? '', /no free RAM/);
});

test('wants either paths or a pid', async () => {
    const { log } = start();

    for (const args of [{}, { paths: [] }, { pid: 1, paths: ['x.js'] }]) {
        await assert.rejects(log(args), /either `paths` or a `pid`/);
    }
});
