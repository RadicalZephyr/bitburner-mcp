import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFiles } from '../src/files.ts';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createScripts } from '../src/scripts.ts';
import { createFileTools } from '../src/tools/files.ts';
import { fakeGame } from './fake_game.ts';

function start(game = fakeGame()) {
    const onDemand = createOnDemand(game.ns);
    const scripts = createScripts(game.ns, onDemand);
    const tools = createFileTools(
        game.ns,
        createQueue(),
        createFiles(scripts, onDemand),
    );
    game.files.set('hack.js', 'export async function main(ns) {}');
    game.files.set('lib/notes.txt', 'some notes');
    const call = async (name: string, args = {}) => tools[name]!(args);
    return { game, call };
}

test('lists files, all or some', async () => {
    const { call } = start();

    assert.deepEqual(await call('list_files'), [
        'hack.js',
        'lib/notes.txt',
        'mcp/mcp.js',
    ]);
    assert.deepEqual(await call('list_files', { filter: 'notes' }), [
        'lib/notes.txt',
    ]);
});

test('reads a file, with or without a leading slash', async () => {
    const { call } = start();

    for (const path of ['lib/notes.txt', '/lib/notes.txt']) {
        assert.equal(await call('read_file', { path }), 'some notes');
    }
});

test('says so when there is no such file', async () => {
    const { call } = start();

    for (const name of ['read_file', 'check_ram']) {
        await assert.rejects(call(name, { path: 'notes.txt' }), {
            message: 'There is no notes.txt on home.',
        });
    }
});

test('refuses paths the game would resolve against our own folder', async () => {
    const { game, call } = start();

    for (const path of ['./hack.js', '../hack.js', 'lib//x.js', 'lib/', '']) {
        for (const name of ['read_file', 'check_ram', 'write_file']) {
            const args = { path, content: '', replace: true };
            await assert.rejects(call(name, args), /isn't a full path/, path);
        }
    }
    assert.equal(game.files.size, 3);
});

test('writes a new file', async () => {
    const { game, call } = start();

    const result = await call('write_file', { path: 'new.js', content: 'x' });

    assert.deepEqual(result, { path: 'new.js', replaced: false });
    assert.equal(game.files.get('new.js'), 'x');
});

test('only replaces a file when told to', async () => {
    const { game, call } = start();
    const args = { path: 'lib/notes.txt', content: 'new notes' };

    for (const extra of [{}, { replace: false }]) {
        await assert.rejects(
            call('write_file', { ...args, ...extra }),
            /already exists, so nothing was written/,
        );
    }
    assert.equal(game.files.get('lib/notes.txt'), 'some notes');

    assert.deepEqual(await call('write_file', { ...args, replace: true }), {
        path: 'lib/notes.txt',
        replaced: true,
    });
    assert.equal(game.files.get('lib/notes.txt'), 'new notes');
});

test("never writes over the MCP server's own files", async () => {
    const { game, call } = start();

    for (const path of ['mcp/mcp.js', '/mcp/mcp.js', 'mcp/new.js']) {
        await assert.rejects(
            call('write_file', { path, content: '', replace: true }),
            /MCP server's own files/,
        );
    }
    assert.equal(game.files.get('mcp/mcp.js'), 'our own code');
});

test('says what a script costs, without starting it', async () => {
    const { game, call } = start();

    assert.deepEqual(await call('check_ram', { path: 'hack.js' }), { gb: 1.6 });
    assert.deepEqual(game.started, []);
});

test('says what is wrong with a script that has no cost', async () => {
    const { game, call } = start();
    game.files.set('bad.js', 'let x = (;');

    await assert.rejects(
        call('check_ram', { path: 'bad.js' }),
        /can't work out what bad\.js needs\. run: Syntax error.*\(1:9\)/,
    );
    assert.deepEqual(game.started, []);
});

test('each tool only claims the RAM it needs, once', async () => {
    const { game, call } = start();
    const claims = () => game.claims.map((gb) => gb.toFixed(1));

    await call('read_file', { path: 'hack.js' });
    await call('list_files');
    assert.deepEqual(claims(), ['2.3']);

    await call('check_ram', { path: 'hack.js' });
    await call('check_ram', { path: 'hack.js' });
    assert.deepEqual(claims(), ['2.3', '2.4']);
});
