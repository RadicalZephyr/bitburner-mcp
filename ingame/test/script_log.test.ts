import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createScriptLog } from '../src/tools/script_log.ts';
import { fakeGame } from './fake_game.ts';

function start() {
    const game = fakeGame();
    const { ns } = game;
    const queue = createQueue();
    const scripts = createScripts(ns, createOnDemand(ns));
    const runner = createRunner(ns, queue, scripts, 2000);
    const tool = createScriptLog(ns, queue, runner);
    /** Start a script, and give it time to print. */
    const launch = async (body: string) => {
        const code = `export async function main(ns) { ${body} }`;
        game.files.set('x.js', code);
        const pid = await queue(() => scripts.start('x.js', []));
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
    });
});

test('tells a quiet script from one that is not there', async () => {
    const { launch, log } = start();
    const quiet = await launch('await ns.sleep(1e6);');
    const ended = await launch('');

    assert.deepEqual(await log({ pid: quiet }), { running: true, log: [] });
    assert.deepEqual(await log({ pid: ended }), { running: false, log: [] });
    await assert.rejects(
        log({ pid: 999 }),
        /doesn't know a script with pid 999/,
    );
});
