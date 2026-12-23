import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createAskPermission } from '../src/tools/ask_permission.ts';
import { gameTools } from '../src/tools/index.ts';
import { fakeGame } from './fake_game.ts';

const FILE = 'mcp/permission.json';

function setUp(answerMs = 1000) {
    const game = fakeGame();
    const queue = createQueue();
    const permission = createAskPermission(game.ns, queue, answerMs);
    const ask = (tier: string) => permission({ tier, app: 'Claude' });
    return { ...game, queue, ask };
}

/** Let everything that can happen without the player happen. */
const settled = () => pause(10);

test('asks once and remembers a yes', async () => {
    const { prompts, files, ask } = setUp();

    const asked = ask('writer');
    await settled();
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!.text, /^Claude wants to save scripts/);
    assert.ok(!files.has(FILE));
    prompts[0]!.resolve(true);

    assert.equal(await asked, 'allowed');
    assert.equal(await ask('writer'), 'allowed');
    assert.equal(prompts.length, 1);
});

test('a no changes nothing, and can be asked about again', async () => {
    const { prompts, files, ask } = setUp();

    const asked = ask('player');
    await settled();
    prompts[0]!.resolve(false);

    assert.equal(await asked, 'refused');
    assert.ok(!files.has(FILE));
    void ask('player');
    await settled();
    assert.equal(prompts.length, 2);
});

test('saving scripts does not include running them, but the other way it does', async () => {
    const { prompts, files, ask } = setUp();

    files.set(FILE, '{"allowed":"writer"}');
    const asked = ask('player');
    await settled();
    assert.match(prompts[0]!.text, /start and stop.*spending your money/);
    prompts[0]!.resolve(true);
    assert.equal(await asked, 'allowed');

    assert.equal(await ask('writer'), 'allowed');
    assert.equal(prompts.length, 1);
});

test('deleting or damaging the file takes the answer back', async () => {
    const { prompts, files, ask } = setUp(20);

    for (const damage of ['', '{', 'null', '{"allowed":"everything"}']) {
        files.set(FILE, damage);
        assert.equal(await ask('writer'), 'waiting', damage);
        prompts.at(-1)!.resolve(false);
        await settled();
    }
});

test('a late yes counts next time', async () => {
    const { prompts, ask } = setUp(20);

    assert.equal(await ask('writer'), 'waiting');
    // Asking again doesn't replace the question that's still open.
    assert.equal(await ask('writer'), 'waiting');
    assert.equal(prompts.length, 1);
    prompts[0]!.resolve(true);
    await settled();

    assert.equal(await ask('writer'), 'allowed');
});

test('questions wait for each other', async () => {
    const { prompts, ask } = setUp();

    const writing = ask('writer');
    const running = ask('player');
    await settled();
    assert.equal(prompts.length, 1);
    prompts[0]!.resolve(false);
    assert.equal(await writing, 'refused');
    await settled();
    assert.equal(prompts.length, 2);
    prompts[1]!.resolve(true);

    assert.equal(await running, 'allowed');
});

test('nobody gets a question they stopped waiting for', async () => {
    const { prompts, ask } = setUp(20);

    assert.deepEqual(await Promise.all([ask('writer'), ask('player')]), [
        'waiting',
        'waiting',
    ]);
    prompts[0]!.resolve(false);
    await settled();

    assert.equal(prompts.length, 1);
});

test('other calls work while the question is open', async () => {
    const { ns, queue, ask, resident } = setUp();

    void ask('writer');
    await settled();
    await queue(() => ns.print('still here'));

    assert.equal(resident.dead, false);
});

test('a model can not write the file itself', async () => {
    const { ns, queue, files } = setUp();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts);
    const tools = gameTools(ns, queue, scripts, onDemand, runner);

    for (const path of [FILE, `/${FILE}`]) {
        const args = { path, content: '{"allowed":"player"}', replace: true };
        await assert.rejects(async () => tools.write_file!(args), /own files/);
    }
    assert.ok(!files.has(FILE));
});
