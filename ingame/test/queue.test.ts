import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createQueue } from '../src/queue.ts';

test('runs one task at a time, in order', async () => {
    const queue = createQueue();
    const first = Promise.withResolvers<void>();
    const started: string[] = [];

    const one = queue(() => {
        started.push('first');
        return first.promise;
    });
    const two = queue(() => started.push('second'));
    await settle();
    assert.deepEqual(started, ['first']);

    first.resolve();
    await Promise.all([one, two]);
    assert.deepEqual(started, ['first', 'second']);
});

test('carries on after a task that throws', async () => {
    const queue = createQueue();

    const bad = queue(() => {
        throw new Error('bad');
    });
    const good = queue(() => 'good');

    await assert.rejects(bad, /bad/);
    assert.equal(await good, 'good');
});
