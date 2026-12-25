import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { converse } from '../src/connection.ts';
import type { Ending, Socket, Tool, Updater } from '../src/connection.ts';

/** The MCP server's end of a socket. */
class FakeSocket implements Socket {
    onopen: Socket['onopen'] = null;
    onmessage: Socket['onmessage'] = null;
    onclose: Socket['onclose'] = null;
    sent: unknown[] = [];
    closed = false;
    readyState = 0;

    send(data: unknown) {
        assert.equal(this.readyState, 1, 'sent to a socket that is not open');
        assert.equal(typeof data, 'string');
        this.sent.push(JSON.parse(data as string));
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.readyState = 3;
        this.onclose?.call(this as never, {} as CloseEvent);
    }

    open() {
        this.readyState = 1;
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

function start(
    tools: Record<string, Tool> = {},
    update: Updater = async () => {},
) {
    const socket = new FakeSocket();
    const logs: string[] = [];
    const log = (text: string) => void logs.push(text);
    const ending = converse(socket, { version: '1.2.3', tools, update, log });
    socket.open();
    socket.receive({ type: 'welcome' });
    const hello = socket.sent.shift();
    return { socket, ending, logs, hello };
}

test('says hello with its version', () => {
    const { hello } = start();

    assert.deepEqual(hello, { type: 'hello', version: '1.2.3' });
});

test('keeps an answer to itself once the socket is closing', async () => {
    let finish = (_: string) => {};
    const slow = () => new Promise<string>((resolve) => (finish = resolve));
    const socket = new FakeSocket();
    const options = { version: '1', tools: { slow }, log: () => {} };
    converse(socket, { ...options, update: async () => {} });
    socket.open();
    socket.call(1, 'slow');
    // `close` has been called, and `onclose` hasn't yet.
    socket.readyState = 2;

    finish('done');
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(socket.sent, [{ type: 'hello', version: '1' }]);
});

test('says which version of the game this is, once it is welcome', () => {
    const socket = new FakeSocket();
    const options = { version: '1', gameVersion: '3.0.1', tools: {} };
    const update = async () => {};
    converse(socket, { ...options, update, log: () => {} });
    socket.open();
    assert.equal(socket.sent.length, 1);

    socket.receive({ type: 'welcome' });

    assert.deepEqual(socket.sent[1], { type: 'game', version: '3.0.1' });
});

test('says once per connection when it is the late game', async () => {
    let reach = () => {};
    const lateGame = new Promise<void>((resolve) => (reach = resolve));
    const socket = new FakeSocket();
    const options = { version: '1', tools: {}, lateGame, log: () => {} };
    converse(socket, { ...options, update: async () => {} });
    socket.open();
    // Not before the server has agreed to our version.
    await settle();
    socket.receive({ type: 'welcome' });
    await settle();
    assert.deepEqual(socket.sent, [{ type: 'hello', version: '1' }]);

    reach();
    await settle();

    assert.deepEqual(socket.sent.slice(1), [{ type: 'late_game' }]);
});

test('says that it is there, also while a tool is busy', async () => {
    const { socket } = start({ slow: () => new Promise(() => {}) });
    socket.call(1, 'slow');

    socket.receive({ type: 'ping' });
    await settle();

    assert.deepEqual(socket.sent, [{ type: 'pong' }]);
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

test('answers calls as they finish', async () => {
    const slow = Promise.withResolvers<string>();
    const { socket } = start({ slow: () => slow.promise, fast: () => 'fast' });

    socket.call(1, 'slow');
    socket.call(2, 'fast');
    await settle();
    assert.deepEqual(socket.sent, [{ type: 'result', id: 2, value: 'fast' }]);

    slow.resolve('slow');
    await settle();
    assert.deepEqual(socket.sent[1], { type: 'result', id: 1, value: 'slow' });
});

test('says why it ended', async () => {
    const closed = start();
    closed.socket.close();
    assert.equal(await closed.ending, 'closed');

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

test('updates while staying connected, and says what goes wrong', async () => {
    let result: Ending | undefined;
    const { socket } = start({}, async (update, ended, failed) => {
        assert.equal(update.version, '2.0.0');
        assert.equal(update.script, 'new code');
        failed('no RAM');
        result = await ended;
    });

    socket.receive({ type: 'outdated', version: '2.0.0', script: 'new code' });
    await settle();
    assert.deepEqual(socket.sent, [
        { type: 'update_failed', message: 'no RAM' },
    ]);
    assert.equal(socket.closed, false);

    socket.receive({ type: 'replaced' });
    await settle();
    assert.equal(result, 'replaced');
});

test('tells a slow tool when its call is cancelled', async () => {
    const signals: AbortSignal[] = [];
    const never = new Promise(() => {});
    const { socket } = start({
        slow: (_args, signal) => {
            signals.push(signal!);
            return never;
        },
    });
    socket.call(1, 'slow');
    socket.call(2, 'slow');

    socket.receive({ type: 'cancel', id: 1 });
    socket.receive({ type: 'cancel', id: 99 });
    assert.deepEqual(
        signals.map((signal) => signal.aborted),
        [true, false],
    );

    // Nobody can get an answer once the connection is gone.
    socket.close();
    await settle();
    assert.equal(signals[1]?.aborted, true);
});
