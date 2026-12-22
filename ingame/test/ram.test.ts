import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { wrap } from '../src/runner.ts';
import { statusOf } from '../src/script_status.ts';
import { prepare, start } from '../src/tools/run_script.ts';
import { detailsOf, SURVEY, totalsOf } from '../src/tools/servers.ts';
import { waitFor } from '../src/tools/wait_until.ts';
import { sample } from '../src/tools/watch.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

/** Every name that costs RAM, going by the docs in the type definitions. */
function costlyNames(): Set<string> {
    const names = new Set(['window', 'document']);
    visit(read('NetscriptDefinitions.d.ts'), (node) => {
        if (!ts.isMethodSignature(node)) return;
        const cost = /RAM cost: *([\d.]+)/.exec(node.getFullText())?.[1];
        if (Number(cost) > 0) names.add(node.name.getText());
    });
    return names;
}

/** The names in some JavaScript that cost RAM, wherever they appear. */
function charged(javascript: string): Set<string> {
    const found = new Set<string>();
    visit(javascript, (node) => {
        if (ts.isIdentifier(node) && costly.has(node.text)) {
            found.add(node.text);
        }
    });
    return found;
}

function visit(source: string, callback: (node: ts.Node) => void) {
    const walk = (node: ts.Node) => {
        callback(node);
        ts.forEachChild(node, walk);
    };
    walk(ts.createSourceFile('file.ts', source, ts.ScriptTarget.ESNext, true));
}

const costly = costlyNames();

test('knows what costs RAM', () => {
    for (const name of ['run', 'kill', 'getPlayer', 'attempt', 'connect']) {
        assert.ok(costly.has(name), name);
    }
    assert.ok(!costly.has('print'));
});

// The game charges for a name whatever it means, so a local variable called
// `run` costs as much as `ns.run`.
test('mcp.js only names the ns functions it means to pay for', () => {
    const names = new Set<string>();
    for (const path of readdirSync(new URL('src', root), { recursive: true })) {
        if (!String(path).endsWith('.ts')) continue;
        const { outputText } = ts.transpileModule(read(`src/${path}`), {
            compilerOptions: { target: ts.ScriptTarget.ESNext },
        });
        for (const name of charged(outputText)) names.add(name);
    }

    assert.deepEqual([...names], ['getPlayer']);
});

test('the script around the code we run costs nothing', () => {
    assert.deepEqual([...charged(wrap(''))], []);
});

// A script needs 1.6GB on top of these.
test('looking at servers costs what we say it does', () => {
    assert.deepEqual([...charged(wrap(detailsOf(['x'])))].sort(), [
        'getServerMaxMoney', // 0.1
        'getServerMaxRam', // 0.05
        'getServerMinSecurityLevel', // 0.1
        'getServerMoneyAvailable', // 0.1
        'getServerSecurityLevel', // 0.1
        'getServerUsedRam', // 0.05
        'hasRootAccess', // 0.05
        'ps', // 0.2
    ]);
    assert.deepEqual([...charged(wrap(SURVEY))].sort(), [
        'getServerGrowth', // 0.1
        'getServerMaxMoney', // 0.1
        'getServerMaxRam', // 0.05
        'getServerMinSecurityLevel', // 0.1
        'getServerNumPortsRequired', // 0.1
        'getServerRequiredHackingLevel', // 0.1
        'hasRootAccess', // 0.05
        'scan', // 0.2
    ]);
    assert.deepEqual([...charged(wrap(totalsOf([])))].sort(), [
        'getServerMaxRam', // 0.05
        'getServerUsedRam', // 0.05
        'hasRootAccess', // 0.05
        'ps', // 0.2
        'scan', // 0.2
    ]);
});

// All together they'd need 4.2GB, which doesn't fit on a new player's home.
test('no step of starting a script needs more than 3GB', () => {
    const names = (code: string) => [...charged(wrap(code))].sort();

    assert.deepEqual(names(prepare('x', 'a.js', [])), [
        'ps', // 0.2
        'scp', // 0.6
    ]);
    assert.deepEqual(names(prepare('home', 'a.js', [])), ['ps']);
    assert.deepEqual(names(start('x', 'a.js', 1, [])), ['exec']); // 1.3
    assert.deepEqual(names(statusOf(1, 1, 1)), [
        'getRecentScripts', // 0.2
        'isRunning', // 0.1
    ]);
});

test('watching costs what we say it does', () => {
    assert.deepEqual([...charged(wrap(sample(['x'], 1, 1)))].sort(), [
        'getMoneySources', // 1
        'getPlayer', // 0.5
        'getServerMoneyAvailable', // 0.1
        'getServerSecurityLevel', // 0.1
        'hasRootAccess', // 0.05
    ]);
    assert.deepEqual([...charged(wrap(waitFor({}, 1)))].sort(), [
        'getHackingLevel', // 0.05
        'getRecentScripts', // 0.2
        'getServerMoneyAvailable', // 0.1
        'getServerSecurityLevel', // 0.1
        'hasRootAccess', // 0.05
        'isRunning', // 0.1
    ]);
});

// A new player's home has 8GB, and mcp.js can hold 3.9GB of it.
test('the first script in the guide fits next to mcp.js', () => {
    const page = read('../guide/early/about/first_script.md');
    const script = /```js\n([^]*?)```/.exec(page)?.[1] ?? '';
    const definitions = read('NetscriptDefinitions.d.ts');
    const costs = new Map<string, number>();
    visit(definitions, (node) => {
        if (!ts.isMethodSignature(node)) return;
        const cost = /RAM cost: *([\d.]+)/.exec(node.getFullText())?.[1];
        const name = node.name.getText();
        costs.set(name, Math.max(costs.get(name) ?? 0, Number(cost ?? 0)));
    });

    const names = [...charged(script)];
    assert.deepEqual(names, ['nuke', 'hack']);
    const total = names.reduce((sum, name) => sum + costs.get(name)!, 1.6);
    assert.ok(total <= 8 - 3.9, `${total}GB`);
});
