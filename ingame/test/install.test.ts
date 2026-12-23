import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createFiles } from '../src/files.ts';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createInstall } from '../src/tools/install.ts';
import { fakeGame } from './fake_game.ts';

const URL = 'ws://localhost:12527';

function start(askMs = 1000, files?: Map<string, string>) {
    const game = fakeGame(100, 'mcp/mcp.js', [URL]);
    for (const [path, text] of files ?? []) game.files.set(path, text);
    game.files.set('start.js', 'export async function main(ns) {}');
    const alerts: string[] = [];
    Object.assign(game.ns, { alert: (text: string) => alerts.push(text) });
    game.late.waiting = ['BitWire', 'NeuroFlux Governor', 'NeuroFlux Governor'];
    const { ns } = game;
    const queue = createQueue();
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const runner = createRunner(ns, queue, scripts, 500);
    const tools = createInstall(
        ns,
        queue,
        createFiles(scripts, onDemand),
        runner,
        askMs,
    );
    const install = async (args = {}, signal?: AbortSignal) =>
        tools.install_augmentations(
            { id: '7', ask: true, app: 'Claude', ...args },
            signal,
        );
    /** It never answers when it works. */
    const begin = async (args = {}) => {
        install(args).catch(() => undefined);
        await pause(80);
    };
    const report = async (id: string) => tools.installed({ id });
    return { ...game, install, begin, report, alerts };
}

test('asks, installs, and starts mcp.js again with its address', async () => {
    const { begin, prompts, late, resident, files } = start();

    await begin({ then: 'start.js' });
    assert.equal(prompts.length, 1);
    assert.match(
        prompts[0]!.text,
        /^Claude wants to install.*BitWire\nNeuroFlux Governor \(2 times\)\n.*You lose your money/s,
    );
    assert.deepEqual(late.installed, []);
    prompts[0]!.resolve(true);
    await pause(80);

    assert.equal(late.installed.length, 3);
    assert.equal(resident.dead, true);
    const after = files.get(late.callback!)!;
    assert.ok(after.includes(`ns.run("mcp/mcp.js", 1, "${URL}");`), after);
});

test('says afterwards what changed', async () => {
    const before = start();
    await before.begin({ ask: false });
    const { late, files } = before;
    const code = files.get(late.callback!)!.replace('export ', '');
    const again = start(1000, files);
    again.late.mults = late.mults;
    // Nobody can say so before the game has run this.
    await assert.rejects(again.report('7'), /nothing was installed/);
    const ran: unknown[][] = [];
    await new Function('ns', `${code}\nreturn main(ns);`)({
        write: (path: string, text: string) => again.files.set(path, text),
        run: (...args: unknown[]) => ran.push(args),
    });

    assert.deepEqual(ran, [['mcp/mcp.js', 1, URL]]);
    assert.deepEqual(await again.report('7'), {
        installed: { BitWire: 1, 'NeuroFlux Governor': 2 },
        tookSeconds: 0,
        multipliers: { hacking: [1, 1.25] },
    });
    // An earlier install says nothing about this one.
    await assert.rejects(again.report('8'), /nothing was installed/);
});

test('only a clear false leaves out the question', async () => {
    for (const ask of [undefined, null, 'false', 0, true]) {
        const { begin, prompts, late } = start();
        await begin({ ask });
        assert.equal(prompts.length, 1, String(ask));
        assert.deepEqual(late.installed, []);
    }
    const { begin, prompts, late } = start();
    await begin({ ask: false });
    assert.equal(prompts.length, 0);
    assert.equal(late.installed.length, 3);
});

test('asks again every time, and a no installs nothing', async () => {
    const { install, prompts, late } = start();

    for (const time of [1, 2]) {
        const refused = install();
        await pause(80);
        assert.equal(prompts.length, time);
        prompts.at(-1)!.resolve(false);
        assert.equal(await refused, 'refused');
    }
    assert.deepEqual(late.installed, []);
});

test('a yes that comes too late installs nothing, and says so', async () => {
    const { install, prompts, late, alerts } = start(50);
    assert.equal(await install(), 'unanswered');

    prompts[0]!.resolve(true);
    await pause(80);

    assert.deepEqual(late.installed, []);
    assert.match(alerts.join(), /too old, so nothing was installed/);
});

test('a yes after the call was cancelled installs nothing', async () => {
    const { install, prompts, late, alerts } = start();
    const cancel = new AbortController();
    const cancelled = install({}, cancel.signal);
    await pause(80);
    cancel.abort();
    assert.equal(await cancelled, 'unanswered');

    prompts[0]!.resolve(true);
    await pause(80);

    assert.deepEqual(late.installed, []);
    assert.equal(alerts.length, 1);
});

test('does not ask about what can not work', async () => {
    const { install, prompts, late } = start();

    await assert.rejects(install({ then: 'no.js' }), /There is no no\.js/);
    await assert.rejects(install({ then: 'mcp/mcp.js' }), /own files/);
    late.access = false;
    await assert.rejects(install(), /Nothing was installed.*BitNode 4/s);
    late.access = true;
    late.waiting = [];
    await assert.rejects(install(), /nothing to install/);
    assert.equal(prompts.length, 0);
});
