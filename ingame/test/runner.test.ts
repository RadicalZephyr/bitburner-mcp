import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createScripts } from '../src/scripts.ts';
import { gameTools } from '../src/tools/index.ts';
import { createRunner } from '../src/runner.ts';
import { fakeGame } from './fake_game.ts';

/** The runner in a fake game, with a time limit short enough to hit. */
function start(game = fakeGame()) {
    const { ns } = game;
    const scripts = createScripts(ns, createOnDemand(ns));
    const runner = createRunner(ns, createQueue(), scripts, 200);
    return { game, run: (code: string) => runner('mcp/test.js', code) };
}

test('returns the value and what the code printed', async () => {
    const { run } = start();

    assert.deepEqual(
        await run('ns.print("hi"); await ns.sleep(5); return [1, 2];'),
        { value: [1, 2], logs: ['hi'] },
    );
    assert.deepEqual(await run('// nothing, and a comment last'), {
        value: null,
        logs: [],
    });
});

test('says what the code threw, and what it had printed', async () => {
    const { run } = start();

    await assert.rejects(run('ns.print("hi"); throw new Error("oops");'), {
        message: 'Error: oops (line 1)\n\nIt had printed:\nhi',
    });
});

test('gives the line of an error in the code', async () => {
    const { run } = start();

    await assert.rejects(run('await ns.sleep(1);\n\nnull.x;'), {
        message:
            "TypeError: Cannot read properties of null (reading 'x') (line 3)",
    });
});

test('leaves our wrapper out of the errors from ns', async () => {
    const { run } = start();
    const stack = 'Stack:\\nmcp/test.js:L3@code';

    for (const main of ['main', 'async main']) {
        await assert.rejects(
            run(`throw "bad\\n\\n${stack}\\nmcp/test.js:L4@${main}"`),
            { message: 'bad\n\nStack:\nmcp/test.js:L3@code' },
        );
    }
});

test('gives the column of a syntax error in the code', async () => {
    const { run } = start();

    await assert.rejects(run('return (;'), /Line 1, Column: 8\. .*\(1:8\)/);
});

test('says why a script died, not just that it did', async () => {
    const { run } = start();

    await assert.rejects(run('ns.sleep(50); await ns.sleep(50);'), {
        message: 'CONCURRENCY ERROR',
    });
});

test('says so when the player kills the script', async () => {
    const { game, run } = start();

    const result = run('ns.print("hi"); await ns.sleep(1000);');
    await sleep(50);
    game.scripts.get(1)?.die();

    await assert.rejects(result, {
        message:
            'The script was killed before it finished.\n\nIt had printed:\nhi',
    });
});

test('says why the code did not start', async () => {
    const { run } = start();

    await assert.rejects(run('"TOO BIG"'), /didn't start.*26\.60GB/);
});

test('stops code that takes too long', async () => {
    const { game, run } = start();

    for (const code of [
        'ns.print("hi"); await ns.sleep(1e6);',
        'ns.print("hi"); await new Promise(() => {});',
    ]) {
        await assert.rejects(run(code), {
            message:
                'The script was still going after 0.2 seconds, so it was stopped.\n\nIt had printed:\nhi',
        });
    }
    assert.ok([...game.scripts.values()].every((script) => script.dead));
});

test('other tools work while code is running', async () => {
    const game = fakeGame();
    const onDemand = createOnDemand(game.ns);
    const scripts = createScripts(game.ns, onDemand);
    const queue = createQueue();
    const runner = createRunner(game.ns, queue, scripts);
    const tools = gameTools(game.ns, queue, scripts, onDemand, runner);
    let finished = false;

    const running = Promise.resolve(
        tools.run_code!({ code: 'await ns.sleep(100);' }),
    ).then(() => (finished = true));
    await sleep(20);
    await tools.player!({});

    assert.equal(finished, false);
    await running;
});

test('two runs at once keep their own answers', async () => {
    const { run } = start();

    const results = await Promise.all([
        run('await ns.sleep(50); return "one";'),
        run('return "two";'),
    ]);

    assert.deepEqual(
        results.map((result) => result.value),
        ['one', 'two'],
    );
});

test('claims RAM on the first run only', async () => {
    const { game, run } = start();
    assert.deepEqual(game.claims, []);

    await run('');
    await run('');

    assert.deepEqual(game.claims, [3.6]);
});

test('explains when there is no RAM to claim, and tries again', async () => {
    const { game, run } = start(fakeGame(1));

    await assert.rejects(run(''), /isn't enough free RAM/);
    await assert.rejects(run(''), /isn't enough free RAM/);

    assert.equal(game.claims.length, 2);
});

test('stopping mcp.js stops the code', async () => {
    const { game, run } = start();

    const result = run('await ns.sleep(1000);');
    const ended = assert.rejects(result, /killed/);
    await sleep(50);
    game.resident.die();

    assert.equal(game.scripts.get(1)?.dead, true);
    await ended;
});
