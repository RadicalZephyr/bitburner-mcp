import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { wrap } from '../src/runner.ts';
import { ASK } from '../src/late_game.ts';
import { statusOf } from '../src/script_status.ts';
import { soldBy, standingWith } from '../src/tools/factions.ts';
import { INSTALL, LOOK } from '../src/tools/install.ts';
import { prepare, start } from '../src/tools/run_script.ts';
import {
    APART,
    detailsOf,
    runningOn,
    SURVEY,
    totalsOf,
} from '../src/tools/servers.ts';
import { COSTS } from '../src/on_demand.ts';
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

/** What one `ns` function costs, going by the same docs. */
function costOf(name: string): number {
    let gb = 0;
    visit(read('NetscriptDefinitions.d.ts'), (node) => {
        if (!ts.isMethodSignature(node) || node.name.getText() !== name) return;
        const cost = /RAM cost: *([\d.]+)/.exec(node.getFullText())?.[1];
        gb ||= Number(cost ?? 0);
    });
    return gb;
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

// Claiming too little would kill mcp.js, and too much would waste a new
// player's RAM.
test('looking at servers claims exactly what it uses', () => {
    const looks = [
        [detailsOf(['x']), 0.75],
        [SURVEY, 0.8],
        [totalsOf([]), 0.55],
        [totalsOf(['x']), 0.35],
        [runningOn(['x']), 0.35],
    ] as const;
    for (const [{ code, names }, gb] of looks) {
        const used = [...charged(code)].sort();
        assert.deepEqual([...names].sort(), used);
        const total = used.reduce((sum, name) => sum + costOf(name), 0);
        assert.equal(Number(total.toFixed(2)), gb);
    }
});

test('what we pay for functions on demand is what the game charges', () => {
    for (const [name, gb] of COSTS) assert.equal(costOf(name), gb, name);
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

test('looking for the late game costs what we say it does', () => {
    const names = [...charged(wrap(ASK))];
    assert.deepEqual(names, ['getResetInfo']);
    assert.equal(costOf('getResetInfo'), 1);
});

test('looking at factions costs what we say it does', () => {
    const cost = (code: string) =>
        [...charged(wrap(code))].reduce((sum, name) => sum + costOf(name), 1.6);

    assert.equal(Number(cost(standingWith(['x'])).toFixed(2)), 9.85);
    assert.equal(Number(cost(soldBy(['x'], [])).toFixed(2)), 21.6);
    const wait = cost(waitFor({ faction: 'x', reputation_above: 1 }, 1));
    assert.equal(Number((wait - cost(waitFor({}, 1))).toFixed(2)), 1);
    const company = cost(waitFor({ company: 'x', reputation_above: 1 }, 1));
    assert.equal(company, wait);
    const script = cost(waitFor({ script: 'x.js', script_ends: true }, 1));
    assert.equal(Number((script - cost(waitFor({}, 1))).toFixed(2)), 0.2);
});

test('installing costs what we say it does', () => {
    const cost = (code: string) =>
        [...charged(wrap(code))].reduce((sum, name) => sum + costOf(name), 1.6);

    assert.equal(Number(cost(LOOK).toFixed(2)), 7.1);
    assert.equal(Number(cost(INSTALL).toFixed(2)), 6.6);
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
