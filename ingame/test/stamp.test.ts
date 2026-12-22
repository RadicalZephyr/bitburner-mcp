import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stamp } from '../build/stamp.ts';
import { VERSION } from '../src/version.ts';

const code = (rest: string) => `const version = '${VERSION}';${rest}`;
const version = (script: string) =>
    /^\/\/ bitburner-mcp (1\.2\.3\+[0-9a-f]{8})\n/.exec(script)?.[1];

test('puts the version on the first line and in the code', () => {
    const script = stamp(code(''), '1.2.3');

    const found = version(script);
    assert.ok(found, script);
    assert.ok(script.includes(`const version = '${found}';`));
});

test('the version changes with the code, and only then', () => {
    const first = version(stamp(code('a'), '1.2.3'));

    assert.equal(version(stamp(code('a'), '1.2.3')), first);
    assert.notEqual(version(stamp(code('b'), '1.2.3')), first);
});

test('refuses code with nowhere to put the version', () => {
    assert.throws(() => stamp('no version', '1.2.3'), /no __MCP_VERSION__/);
});
