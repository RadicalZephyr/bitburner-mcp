import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { describeApi } from '../build/api.ts';

const definitions = new URL('../definitions/', import.meta.url);
const versions = readdirSync(definitions).map((file) => {
    const source = readFileSync(new URL(file, definitions), 'utf8');
    return {
        version: file.replace('.d.ts', ''),
        early: describeApi(source, false),
        late: describeApi(source, true),
    };
});

test('has the versions that people play', () => {
    assert.deepEqual(versions.map(({ version }) => version).sort(), [
        '3.0.1',
        '3.0.2',
    ]);
});

for (const { version, early, late } of versions) {
    test(`${version}: has every function, with its RAM cost`, () => {
        const functions = Object.entries(late.pages).filter(([, page]) =>
            /^ns\.[\w.]+[<(]/.test(page),
        );

        assert.ok(functions.length > 400, String(functions.length));
        for (const [name, page] of functions) {
            // The game's docs don't give one for these.
            if (name.startsWith('formulas.')) continue;
            assert.match(page, /RAM cost:/i, name);
        }
    });

    test(`${version}: a new player keeps the rest of a group with late parts`, () => {
        assert.ok(early.pages['hacknet.upgradeLevel']);
        assert.ok(early.pages['go.makeMove']);
        assert.equal(early.pages['hacknet.numHashes'], undefined);
        assert.equal(early.pages['go.cheat'], undefined);
        assert.ok(!early.pages.hacknet?.includes('numHashes'));
    });

    test(`${version}: a new player gets types without their late parts`, () => {
        assert.match(early.pages.MoneySource ?? '', /hacknet: number/);
        assert.doesNotMatch(early.pages.MoneySource ?? '', /sleeves/);
        assert.match(late.pages.MoneySource ?? '', /sleeves/);
        assert.match(early.pages.ResetInfo ?? '', /lastAugReset/);
        assert.doesNotMatch(early.pages.ResetInfo ?? '', /node/i);
    });

    test(`${version}: a new player only gets types that something they see uses`, () => {
        const functions = Object.values(early.pages)
            .filter((page) => page.startsWith('ns.'))
            .join('\n');

        for (const [name, page] of Object.entries(early.pages)) {
            if (page.startsWith('ns.')) continue;
            assert.ok(functions.includes(name), name);
        }
    });

    // The words that are fine in the guide but not here. The rest are checked with
    // everything else a new player can get, in `mcp-server/tests/guide.rs`.
    test(`${version}: a new player gets nothing about gangs, corporations or karma`, () => {
        assert.doesNotMatch(JSON.stringify(early), /\bgang|corporation|karma/i);
    });
}
