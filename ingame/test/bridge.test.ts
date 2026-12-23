import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { buildBridge, reasonToStay, type Options } from '../src/bridge.ts';
import type { Socket } from '../src/connection.ts';
import type { Seen } from '../src/tools/screen.ts';

const at = (level: string, more: Partial<Seen> = {}): Seen => ({
    dialogs: [],
    windows: [],
    stats: `HP 10 / 10, Money $1.262k, Hack ${level}, Str 1`,
    ...more,
});
/** The corner is closed, so it has no numbers. */
const CLOSED: Seen = { dialogs: [], windows: [] };
const WOKE_UP = {
    text: 'You slowly drift to sleep as scientists put you under in order to install',
    buttons: [],
};

test('stays when the game stopped us', () => {
    const cases: [Seen | undefined, Seen, string][] = [
        [at('5'), { ...CLOSED, tutorial: 'Welcome' }, 'tutorial'],
        [at('5'), { ...CLOSED, tutorial: '' }, 'tutorial'],
        [at('3,807'), { ...CLOSED, bare: true }, 'hidden'],
        [at('1,453'), at('2'), 'reset'],
        [CLOSED, { ...CLOSED, dialogs: [WOKE_UP] }, 'reset'],
        [undefined, at('1', { dialogs: [WOKE_UP] }), 'reset'],
    ];
    for (const [before, after, reason] of cases) {
        assert.equal(reasonToStay(before, after), reason);
    }
});

test('goes when the player stopped us, or when it cannot tell', () => {
    const cases: [Seen | undefined, Seen][] = [
        [at('12'), at('12')],
        [at('12'), at('13')],
        [at('999'), at('1,000')],
        [CLOSED, CLOSED],
        [at('12'), CLOSED],
        [undefined, at('1')],
        [at('12'), at('12', { dialogs: [{ text: 'Hello', buttons: [] }] })],
    ];
    for (const [before, after] of cases) {
        assert.equal(reasonToStay(before, after), undefined);
    }
});

/** A connection to a server that welcomes everyone. */
class FakeSocket implements Socket {
    onopen: Socket['onopen'] = null;
    onmessage: Socket['onmessage'] = null;
    onclose: Socket['onclose'] = null;
    sent: Record<string, unknown>[] = [];
    closed = false;

    send(data: unknown) {
        this.sent.push(JSON.parse(data as string));
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.onclose?.call(this as never, {} as CloseEvent);
    }

    receive(frame: object) {
        const data = JSON.stringify(frame);
        this.onmessage?.call(this as never, { data } as MessageEvent);
    }
}

function build(after: Seen, more: Partial<Options> = {}) {
    const sockets: FakeSocket[] = [];
    const bridge = buildBridge({
        url: 'ws://localhost:1',
        version: '1.2.3',
        command: 'run mcp/mcp.js ws://localhost:1',
        before: at('50'),
        see: () => after,
        screen: () => 'what they see',
        open: () => {
            const socket = new FakeSocket();
            sockets.push(socket);
            return socket;
        },
        times: { settle: 1, retry: 1, max: 5_000 },
        ...more,
    });
    return { bridge, sockets };
}

test('does not connect when the player stopped us', async () => {
    const { bridge, sockets } = build(at('50'));

    await bridge.done;

    assert.equal(sockets.length, 0);
});

test('goes when the page cannot be read', async () => {
    const see = () => {
        throw new Error("The game's page isn't there.");
    };
    const { bridge, sockets } = build(at('1'), { see });

    await bridge.done;

    assert.equal(sockets.length, 0);
});

test('answers screen, and says what to do about the rest', async () => {
    const { bridge, sockets } = build(at('1'));
    await pause(20);
    const [socket] = sockets;
    assert.ok(socket);
    socket.onopen?.call(socket as never, {} as Event);
    assert.deepEqual(socket.sent.shift(), { type: 'hello', version: '1.2.3' });

    socket.receive({ type: 'call', id: 1, tool: 'screen', args: {} });
    await pause(1);
    assert.deepEqual(socket.sent.shift(), {
        type: 'result',
        id: 1,
        value: 'what they see',
    });
    for (const tool of ['player', 'run_code', 'ask_permission']) {
        socket.receive({ type: 'call', id: 2, tool, args: {} });
        const answer: Record<string, unknown> = socket.sent.shift() ?? {};
        assert.equal(answer.code, 'unknown_tool');
        assert.match(String(answer.message), /only `screen` works/);
        assert.match(
            String(answer.message),
            /\nrun mcp\/mcp\.js ws:\/\/localhost:1\n/,
        );
    }
    bridge.stop();
});

test('says that it cannot update itself', async () => {
    const { bridge, sockets } = build(at('1'));
    await pause(20);
    const [socket] = sockets;

    socket?.receive({ type: 'outdated', version: '2', script: '' });
    await pause(1);

    assert.equal(socket?.sent.at(-1)?.type, 'update_failed');
    bridge.stop();
});

test('connects again until mcp.js is back', async () => {
    const { bridge, sockets } = build(at('1'));
    await pause(20);
    sockets[0]?.close();
    await pause(20);
    assert.equal(sockets.length, 2);

    sockets[1]?.receive({ type: 'replaced' });
    await bridge.done;

    assert.equal(sockets.length, 2);
});

test('can be stopped at any time', async () => {
    const early = build(at('1'));
    early.bridge.stop();
    await early.bridge.done;
    assert.equal(early.sockets.length, 0);

    const later = build(at('1'));
    await pause(20);
    later.bridge.stop();
    await later.bridge.done;
    assert.equal(later.sockets.length, 1);
    assert.equal(later.sockets[0]?.closed, true);
});

test('does not stay forever', async () => {
    const times = { settle: 1, retry: 1, max: 30 };
    const { bridge, sockets } = build(at('1'), { times });

    await bridge.done;

    assert.equal(sockets[0]?.closed, true);
});
