import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { converse } from '../src/connection.ts';
import type { Socket, Tool } from '../src/connection.ts';
import { createQueue } from '../src/queue.ts';

/** The MCP server's end of a socket. */
class FakeSocket implements Socket {
    onopen: Socket['onopen'] = null;
    onmessage: Socket['onmessage'] = null;
    onclose: Socket['onclose'] = null;
    sent: unknown[] = [];
    closed = false;

    send(data: unknown) {
        assert.equal(typeof data, 'string');
        this.sent.push(JSON.parse(data as string));
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.onclose?.call(this as never, {} as CloseEvent);
    }

    open() {
        this.onopen?.call(this as never, {} as Event);
    }

    receive(frame: unknown) {
        this.receiveText(JSON.stringify(frame));
    }

    receiveText(data: string) {
        this.onmessage?.call(this as never, { data } as MessageEvent);
    }

    call(id: number, tool: string, args = {}) {
        this.receive({ type: 'call', id, tool, args });
    }
}

function start(tools: Record<string, Tool> = {}, queue = createQueue()) {
    const socket = new FakeSocket();
    const logs: string[] = [];
    const log = (text: string) => void logs.push(text);
    const ending = converse(socket, { version: '1.2.3', tools, queue, log });
    socket.open();
    socket.receive({ type: 'welcome' });
    const hello = socket.sent.shift();
    return { socket, ending, logs, hello };
}

test('says hello with its version', () => {
    const { hello } = start();

    assert.deepEqual(hello, { type: 'hello', version: '1.2.3' });
});

test('answers a call with what the tool returns', async () => {
    const { socket } = start({ echo: (args) => args });

    socket.call(7, 'echo', { a: 1 });
    await settle();

    assert.deepEqual(socket.sent, [{ type: 'result', id: 7, value: { a: 1 } }]);
});

test('answers a call for a tool it does not have', async () => {
    const { socket } = start();

    socket.call(1, 'nope');
    socket.call(2, 'constructor');
    await settle();

    const codes = socket.sent.map((frame) => (frame as { code: string }).code);
    assert.deepEqual(codes, ['unknown_tool', 'unknown_tool']);
});

test('answers with the message when a tool throws', async () => {
    const { socket } = start({
        error: () => {
            throw new Error('an error');
        },
        string: () => {
            throw 'a string';
        },
        unserialisable: () => 1n,
    });

    socket.call(1, 'error');
    socket.call(2, 'string');
    socket.call(3, 'unserialisable');
    await settle();

    const [error, string, unserialisable] = socket.sent;
    const failed = { type: 'error', code: 'failed' };
    assert.deepEqual(error, { ...failed, id: 1, message: 'an error' });
    assert.deepEqual(string, { ...failed, id: 2, message: 'a string' });
    assert.partialDeepStrictEqual(unserialisable, { ...failed, id: 3 });
});

test('goes quiet when the script is killed', async () => {
    const { socket, ending } = start({
        killed: () => {
            throw Object.assign(new Error('dead'), { name: 'ScriptDeath' });
        },
    });

    socket.call(1, 'killed');

    assert.equal(await ending, 'closed');
    assert.deepEqual(socket.sent, []);
});

test('runs one call at a time', async () => {
    const first = Promise.withResolvers<string>();
    const started: string[] = [];
    const { socket } = start({
        first: () => {
            started.push('first');
            return first.promise;
        },
        second: () => started.push('second'),
    });

    socket.call(1, 'first');
    socket.call(2, 'second');
    await settle();
    assert.deepEqual(started, ['first']);

    first.resolve('done');
    await settle();
    assert.deepEqual(started, ['first', 'second']);
});

test('a call left over from the last connection holds up the next', async () => {
    const queue = createQueue();
    const stuck = Promise.withResolvers<void>();
    const started: string[] = [];
    const tools = {
        stuck: () => stuck.promise,
        waiting: () => started.push('waiting'),
        next: () => started.push('next'),
    };
    const old = start(tools, queue);
    old.socket.call(1, 'stuck');
    old.socket.call(2, 'waiting');
    await settle();
    old.socket.close();

    const fresh = start(tools, queue);
    fresh.socket.call(3, 'next');
    await settle();
    assert.deepEqual(started, []);

    // `waiting` never runs: its caller was told the game disconnected.
    stuck.resolve();
    await settle();
    assert.deepEqual(started, ['next']);
});

test('says why it ended', async () => {
    const closed = start();
    closed.socket.close();
    assert.equal(await closed.ending, 'closed');

    const outdated = start();
    outdated.socket.receive({ type: 'outdated', version: '2.0.0' });
    assert.equal(await outdated.ending, 'outdated');

    const replaced = start();
    replaced.socket.receive({ type: 'replaced' });
    assert.equal(await replaced.ending, 'replaced');
});

test('ignores frames it cannot read', async () => {
    const { socket, logs } = start({ ok: () => 'ok' });

    socket.receiveText('not json');
    socket.receive(null);
    socket.receive({ type: 'from the future' });
    socket.call(1, 'ok');
    await settle();

    assert.deepEqual(socket.sent, [{ type: 'result', id: 1, value: 'ok' }]);
    assert.equal(logs.filter((line) => line.startsWith('WARN')).length, 3);
});
