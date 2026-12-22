import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { wrap } from '../src/tools/run_code.ts';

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

test('the script around run_code costs nothing', () => {
    assert.deepEqual([...charged(wrap(''))], []);
});
