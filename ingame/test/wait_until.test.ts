import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createWaitUntil } from '../src/tools/wait_until.ts';
import { fakeGame, type FakeServer } from './fake_game.ts';

interface Waited {
    happened: string[];
    waitedSeconds: number;
    now: {
        reputation?: number;
        security?: number;
        cash?: number;
        log?: string;
    };
}

function start() {
    const servers: Record<string, FakeServer> = {
        home: { money: 100 },
        near: { money: 70, security: 9 },
    };
    const game = fakeGame(100, 'mcp/mcp.js', [], servers);
    const { ns } = game;
    const queue = createQueue();
    const scripts = createScripts(ns, createOnDemand(ns));
    const tool = createWaitUntil(createRunner(ns, queue, scripts, 500));
    const wait = async (args: object, signal?: AbortSignal) =>
        (await tool({ ...args }, signal)) as Waited;
    /** Start a script that ends after a while. */
    const launch = (ms: number) => {
        const code = `export async function main(ns) { await ns.sleep(${ms}); }`;
        game.files.set('x.js', code);
        return queue(() => scripts.start('x.js', []));
    };
    return { game, servers, wait, launch };
}

test('answers at once when a condition is already met', async () => {
    const { wait } = start();

    assert.deepEqual(await wait({ cash_above: 100, hacking_above: 999 }), {
        happened: ['cash_above'],
        waitedSeconds: 0,
        now: { cash: 100, hacking: 10 },
    });
});

test('any condition wakes it', async () => {
    const { game, servers, wait, launch } = start();
    const pid = await launch(300);
    const all = await Promise.all([
        wait({ cash_above: 500 }),
        wait({ hacking_above: 20 }),
        wait({ host: 'near', money_above: 500, security_below: 1 }),
        wait({ host: 'near', money_above: 9999, security_below: 5 }),
        wait({ pid_ends: pid, cash_above: 1e9 }),
        sleep(200).then(() => {
            servers.home!.money = 500;
            servers.near!.money = 500;
            servers.near!.security = 5;
            game.levels.hacking = 20;
        }),
    ]);

    assert.deepEqual(
        all.slice(0, 5).map((result) => (result as Waited).happened),
        [
            ['cash_above'],
            ['hacking_above'],
            ['money_above'],
            ['security_below'],
            ['pid_ends'],
        ],
    );
    assert.equal((all[3] as Waited).now.security, 5);
});

test('running out of time is an answer too', async () => {
    const { wait } = start();

    const result = await wait({ cash_above: 1e9, max_minutes: 0.01 });

    assert.deepEqual(result.happened, []);
    assert.equal(result.now.cash, 100);
});

test('refuses what could never happen, without waiting', async () => {
    const { wait, launch } = start();
    const began = Date.now();

    for (const [args, problem] of [
        [{}, /nothing to wait for/],
        [{ max_minutes: 1 }, /nothing to wait for/],
        [{ host: 'near' }, /`host` goes with/],
        [{ money_above: 1 }, /`host` goes with/],
        [{ host: 'nope', money_above: 1 }, /Invalid host: 'nope'/],
        [{ pid_ends: 999 }, /No script with pid 999/],
    ] as const) {
        await assert.rejects(wait(args), problem);
    }
    assert.ok(Date.now() - began < 1000);

    const ended = await launch(0);
    await sleep(50);
    const result = await wait({ pid_ends: ended });
    assert.deepEqual(result.happened, ['pid_ends']);
});

test('stops the script when the call is cancelled', async () => {
    const { game, wait } = start();
    const cancel = new AbortController();

    const ended = assert.rejects(
        wait({ cash_above: 1e9 }, cancel.signal),
        /killed/,
    );
    await sleep(50);
    assert.equal(game.scripts.get(1)?.dead, false);
    cancel.abort();

    await ended;
    assert.equal(game.scripts.get(1)?.dead, true);
    await assert.rejects(wait({ cash_above: 1e9 }, cancel.signal), /cancelled/);
    assert.equal(game.scripts.size, 1);
});

test('waits for reputation with a faction', async () => {
    const { game, wait } = start();
    game.late.factions.CyberSec = { reputation: 10 };
    setTimeout(() => (game.late.factions.CyberSec!.reputation = 100.4), 100);

    const { happened, now } = await wait({
        faction: 'CyberSec',
        reputation_above: 100,
    });

    assert.deepEqual(happened, ['reputation_above']);
    assert.equal(now.reputation, 100);
});

test('wants a faction and its reputation together, and access', async () => {
    const { game, wait } = start();

    for (const args of [{ faction: 'CyberSec' }, { reputation_above: 1 }]) {
        await assert.rejects(wait(args), /goes together/);
    }
    game.late.access = false;
    await assert.rejects(
        wait({ faction: 'CyberSec', reputation_above: 1 }),
        /only lets scripts see this in BitNode 4.*`screen`/s,
    );
});

/** A script on home that logs, one step at a time, and then ends. */
async function logging(
    { game, launch }: ReturnType<typeof start>,
    ...steps: [ms: number, line: string][]
) {
    const pid = await launch(steps.reduce((sum, [ms]) => sum + ms, 100));
    const script = game.scripts.get(pid)!;
    void (async () => {
        for (const [ms, line] of steps) {
            await sleep(ms);
            script.logs.push(line);
        }
    })();
    return pid;
}

test('waits for a script by its name', async () => {
    const started = start();
    await started.launch(100);
    await started.launch(400);

    const ends = await started.wait({ script: '/x.js', script_ends: true });

    // All copies, not just the first.
    assert.deepEqual(ends.happened, ['script_ends']);
    assert.equal(
        [...started.game.scripts.values()]
            .slice(0, 2)
            .every(({ dead }) => dead),
        true,
    );
    // One that ended a moment ago counts too.
    const again = await started.wait({ script: 'x.js', script_ends: true });
    assert.deepEqual(again.happened, ['script_ends']);
});

test('waits for a line in a log, also one from before', async () => {
    const started = start();
    await logging(started, [0, 'began'], [150, 'bought 3 of 5'], [2000, 'x']);

    for (const [text, line] of [
        ['3 of', 'bought 3 of 5'],
        ['beg', 'began'],
    ]) {
        const { happened, now } = await started.wait({
            script: 'x.js',
            log_contains: text,
        });
        assert.deepEqual(happened, ['log_contains']);
        assert.equal(now.log, line);
    }
});

test('says when nothing new comes into a log', async () => {
    const started = start();
    await logging(started, [100, 'one'], [100, 'waiting'], [3000, 'x']);

    const { happened, now } = await started.wait({
        script: 'x.js',
        script_ends: true,
        stalled_minutes: 0.01,
        max_minutes: 0.05,
    });

    assert.deepEqual(happened, ['stalled_minutes']);
    assert.equal(now.log, 'waiting');
});

test('the lines about sleeping are not news', async () => {
    const started = start();
    const pid = await logging(started, [0, 'one'], [0, 'waiting'], [3000, 'x']);
    const script = started.game.scripts.get(pid)!;
    await sleep(30);
    // A full log, where each line pushes out the oldest.
    const timer = setInterval(() => {
        script.logs.push('sleep: Sleeping for 0.100 seconds.');
        if (script.logs.length > 4) script.logs.shift();
    }, 100);

    const { happened, now, waitedSeconds } = await started.wait({
        script: 'x.js',
        stalled_minutes: 0.02,
        max_minutes: 0.05,
    });
    clearInterval(timer);

    assert.deepEqual(happened, ['stalled_minutes']);
    assert.equal(now.log, 'waiting');
    assert.ok(waitedSeconds <= 2, `${waitedSeconds}s`);
});

test('does not wait for the log of a script that has ended', async () => {
    const started = start();
    await logging(started, [50, 'done, or not']);

    const { happened, now } = await started.wait({
        script: 'x.js',
        log_contains: 'bought',
        stalled_minutes: 5,
    });

    assert.deepEqual(happened, ['script_ended']);
    assert.equal(now.log, 'done, or not');
});

test('waits for reputation with a company', async () => {
    const { game, wait } = start();
    game.late.companies['ECorp'] = 500;

    const result = await wait({ company: 'ECorp', reputation_above: 400 });

    assert.deepEqual(result.happened, ['reputation_above']);
    assert.equal(result.now.reputation, 500);
});

test('refuses what is unclear about a script', async () => {
    const { wait, launch } = start();
    await launch(3000);
    await launch(3000);

    for (const [args, problem] of [
        [{ script: 'x.js' }, /`script` goes with/],
        [{ script: 'x.js', script_ends: false }, /`script` goes with/],
        [{ log_contains: 'x' }, /`script` goes with/],
        [
            { script: 'no.js', script_ends: true },
            /no\.js isn't running on home/,
        ],
        [{ script: 'x.js', log_contains: 'x' }, /2 copies.*pids: \d+, \d+/],
        [{ script: 'x.js', stalled_minutes: 10 }, /less than `max_minutes`/],
        [{ faction: 'a', company: 'b', reputation_above: 1 }, /one at a time/],
        [
            { host: 'nope', script: 'x.js', script_ends: true },
            /Invalid host: 'nope'/,
        ],
    ] as const) {
        await assert.rejects(wait(args), problem);
    }
});
