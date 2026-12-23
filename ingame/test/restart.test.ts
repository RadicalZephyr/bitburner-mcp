import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createQueue } from '../src/queue.ts';
import { createRestart, enter } from '../src/restart.ts';
import { fakeGame } from './fake_game.ts';

const FILE = 'mcp/restart.json';

async function start(saved?: string) {
    const game = fakeGame();
    if (saved !== undefined) game.files.set(FILE, saved);
    const restart = await createRestart(game.ns, createQueue());
    return { game, restart };
}

for (const said of [true, false]) {
    test(`asks once, and remembers a ${said ? 'yes' : 'no'}`, async () => {
        const { game, restart } = await start();
        assert.equal(restart.allowed(), false);

        const asking = restart.ask();
        await pause(5);
        assert.match(game.prompts[0]?.text ?? '', /start itself again/);
        assert.equal(restart.allowed(), false);
        game.prompts[0]?.resolve(said);
        await asking;

        assert.equal(restart.allowed(), said);
        await restart.ask();
        assert.equal(game.prompts.length, 1);
        // Another start of mcp.js reads the same.
        const later = await start(game.files.get(FILE));
        assert.equal(later.restart.allowed(), said);
        await later.restart.ask();
        assert.equal(later.game.prompts.length, 0);
    });
}

test('takes a broken file for no answer', async () => {
    for (const text of ['', 'nonsense', '{"allowed": "yes"}']) {
        const { restart } = await start(text);
        assert.equal(restart.allowed(), false);
    }
});

test('leaves the terminal alone when it cannot type there', () => {
    const page = (input: object | null) =>
        ({ getElementById: () => input }) as unknown as Document;

    assert.equal(enter(page(null), 'run x.js'), false);
    assert.equal(enter(page({ disabled: true, value: '' }), 'run x.js'), false);
    assert.equal(enter(page({ value: 'hel' }), 'run x.js'), false);
});
