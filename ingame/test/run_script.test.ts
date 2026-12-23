import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFiles } from '../src/files.ts';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createRunScript } from '../src/tools/run_script.ts';
import { fakeGame } from './fake_game.ts';

/** Stays up, and says what it was given. */
const STAYS = `export async function main(ns) {
    ns.print('started with ' + JSON.stringify(ns.args));
    await ns.sleep(1e6);
}`;
const ENDS = `export async function main(ns) { ns.print('all done'); }`;

interface Result {
    pid: number;
    running: boolean;
    log: string[];
    error?: string;
    stopped: { pid: number; log: string[] }[];
    otherCopies: number[];
}

function start() {
    const game = fakeGame(100, 'mcp/mcp.js', [], {
        home: {},
        far: {},
        locked: { locked: true },
    });
    const { ns } = game;
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts, 2000);
    const files = createFiles(scripts, onDemand);
    const howItEnded = async (pid: number) => ({ error: `about ${pid}` });
    const tool = createRunScript(ns, queue, scripts, files, runner, howItEnded);
    game.files.set('stays.js', STAYS);
    game.files.set('ends.js', ENDS);
    const run = async (args: object) =>
        (await tool({ wait_seconds: 0.1, ...args })) as Result;
    /** What's running on a server, without our own steps. */
    const running = (host: string) =>
        [...game.scripts.values()]
            .filter((script) => script.host === host && !script.dead)
            .filter(({ file }) => !file.startsWith('mcp/'));
    return { game, run, running };
}

test('copies a script to a server and starts it there', async () => {
    const { game, run, running } = start();
    game.files.set('lib.js', 'lib');

    const result = await run({
        path: 'stays.js',
        host: 'far',
        threads: 3,
        args: ['x', 2, true],
        also_copy: ['lib.js'],
    });

    assert.equal(game.disks.get('far')?.get('stays.js'), STAYS);
    assert.equal(game.disks.get('far')?.get('lib.js'), 'lib');
    const [script] = running('far');
    assert.deepEqual(script?.args, ['x', 2, true]);
    assert.equal(script?.threads, 3);
    assert.equal(game.scripts.get(result.pid), script);
    assert.equal(result.running, true);
    assert.deepEqual(result.log, ['started with ["x",2,true]']);
});

test('starts it on home when there is no host', async () => {
    const { run, running } = start();

    const result = await run({ path: '/stays.js', threads: 2, args: ['x'] });

    const [script] = running('home');
    assert.equal(script?.threads, 2);
    assert.deepEqual(script?.args, ['x']);
    assert.equal(result.running, true);
});

test('returns the log of a script that already ended', async () => {
    const { run } = start();

    for (const host of ['home', 'far']) {
        const started = Date.now();
        const result = await run({ path: 'ends.js', host, wait_seconds: 1.5 });
        assert.equal(result.running, false);
        assert.deepEqual(result.log, ['all done']);
        assert.ok(Date.now() - started < 1000, 'should not wait for longer');
    }
});

test('replace stops every copy there, and nothing else', async () => {
    const { game, run, running } = start();
    game.files.set('other.js', STAYS);
    const kept = [
        await run({ path: 'stays.js' }),
        await run({ path: 'other.js', host: 'far' }),
    ];
    const old = [
        await run({ path: 'stays.js', host: 'far', args: [1] }),
        await run({ path: 'stays.js', host: 'far', args: [2] }),
    ];
    assert.deepEqual(old[1]?.otherCopies, [old[0]?.pid]);
    assert.deepEqual(old[1]?.stopped, []);

    const result = await run({ path: 'stays.js', host: 'far', replace: true });

    assert.deepEqual(
        result.stopped,
        old.map(({ pid }, index) => ({
            pid,
            log: [`started with [${index + 1}]`],
        })),
    );
    assert.deepEqual(result.otherCopies, []);
    assert.equal(running('far').length, 2);
    for (const { pid } of kept) {
        assert.equal(game.scripts.get(pid)?.dead, false);
    }
});

test('keeps the end of the old log, even if there is none', async () => {
    const { game, run } = start();
    const lines = 'for (let i = 1; i <= 30; i++) ns.print(`line ${i}`);';
    const stays = (body: string) =>
        `export async function main(ns) { ${body} await ns.sleep(1e6); }`;
    game.files.set('stays.js', stays(lines));
    await run({ path: 'stays.js' });

    game.files.set('stays.js', stays(''));
    const second = await run({ path: 'stays.js', replace: true });
    assert.equal(second.stopped[0]?.log.length, 10);
    assert.equal(second.stopped[0]?.log.at(-1), 'line 30');

    const third = await run({ path: 'stays.js', replace: true });
    assert.deepEqual(third.stopped, [{ pid: second.pid, log: [] }]);
});

test('a mistake in the files leaves the old copy running', async () => {
    const { game, run, running } = start();
    await run({ path: 'stays.js', host: 'far' });
    const replace = { path: 'stays.js', host: 'far', replace: true };

    await assert.rejects(
        run({ ...replace, also_copy: ['missing.js'] }),
        /There is no missing\.js on home/,
    );
    game.files.set('stays.js', 'let x = (;');
    await assert.rejects(run(replace), /can't work out.*Syntax error/);

    assert.equal(running('far').length, 1);
    assert.equal(game.disks.get('far')?.get('stays.js'), STAYS);
});

test('says why it did not start, and whether the old copy is gone', async () => {
    const { game, run, running } = start();
    await run({ path: 'stays.js', host: 'far' });
    game.files.set('stays.js', '"TOO BIG"');

    for (const host of ['home', 'far']) {
        await assert.rejects(
            run({ path: 'stays.js', host }),
            (error: Error) => {
                assert.match(error.message, /stays\.js didn't start.*26\.60GB/);
                assert.doesNotMatch(error.message, /old copy/);
                return true;
            },
        );
    }
    await assert.rejects(
        run({ path: 'stays.js', host: 'far', replace: true }),
        /26\.60GB.*old copy was already stopped[^]*end of its log[^]*started with \[\]/,
    );
    assert.equal(running('far').length, 0);
});

test('says what is wrong with the server', async () => {
    const { run } = start();

    await assert.rejects(
        run({ path: 'stays.js', host: 'nope' }),
        (error: Error) => {
            assert.match(error.message, /Invalid host: 'nope'/);
            // None of our own step's log.
            assert.doesNotMatch(error.message, /enableLog/);
            return true;
        },
    );
    await assert.rejects(
        run({ path: 'stays.js', host: 'locked' }),
        /could not be copied to locked\. scp: no root access/,
    );
});

test("never touches the MCP server's own scripts", async () => {
    const { game, run } = start();

    await assert.rejects(
        run({ path: 'mcp/mcp.js', replace: true }),
        /MCP server's own files/,
    );
    assert.equal(game.resident.dead, false);
});

test('says how a script ended, but only once it has', async () => {
    const { run } = start();

    const ended = await run({ path: 'ends.js' });
    assert.equal(ended.error, `about ${ended.pid}`);
    assert.equal((await run({ path: 'stays.js' })).error, undefined);
});
