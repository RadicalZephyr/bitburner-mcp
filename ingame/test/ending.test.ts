import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHowItEnded } from '../src/ending.ts';
import type { Seen } from '../src/tools/screen.ts';

const NOTHING: Seen = { dialogs: [], windows: [] };

/** The game's box, as the page has it. */
function box(script: string, pid: number): Seen {
    const text = `TYPE ERROR
TypeError: Cannot read properties of null (reading 'foo')
Stack: TypeError: Cannot read properties of null (reading 'foo')
    at main (home/\u200b${script}:4:25)
    at https:/\u200b/\u200bbitburner-official.github.io/\u200bdist/\u200bmain.bundle.js:8:448301
Script: ${script}
PID: ${pid}
Suppress error modals (5 min)
Close
View Script Logs
Errors Page`;
    return { ...NOTHING, dialogs: [{ text, buttons: ['Close'] }] };
}

const asked = (pid: number, log: string[] | undefined, ...pages: Seen[]) => {
    const see = () => {
        const page = pages.length > 1 ? pages.shift() : pages[0];
        if (page === undefined) throw new Error("The game's page isn't there.");
        return page;
    };
    return createHowItEnded(see, 1)(pid, log);
};

test('adds nothing when the log says how it ended', async () => {
    const page = box('a.js', 6);
    for (const last of [
        'Script finished running',
        'Script crashed due to an error: Error: boom',
        'main() terminated.',
        'Script killed by script x.js with PID 3',
    ]) {
        assert.deepEqual(await asked(6, ['x', last], page), {});
    }
    assert.deepEqual(await asked(6, undefined, page), {});
});

test('gets the error from the box about this script', async () => {
    assert.deepEqual(await asked(6, ['x'], box('a.js', 6)), {
        error: `TYPE ERROR
TypeError: Cannot read properties of null (reading 'foo')
Stack: TypeError: Cannot read properties of null (reading 'foo')
    at main (home/a.js:4:25)`,
    });
});

test('waits a moment for the box', async () => {
    const { error } = await asked(6, [], NOTHING, box('a.js', 6));

    assert.match(error ?? '', /^TYPE ERROR/);
});

test('does not take the error of another run or script', async () => {
    const { error, ending } = await asked(9, [], box('a.js', 6));

    assert.equal(error, undefined);
    assert.match(ending ?? '', /a\.js \(pid 6\).*Recent Errors/s);
});

test('says when there is no error to see', async () => {
    const other = { text: 'You bought a TOR router!', buttons: [] };
    for (const page of [NOTHING, { ...NOTHING, dialogs: [other] }]) {
        const { error, ending } = await asked(9, [], page);

        assert.equal(error, undefined);
        assert.match(ending ?? '', /probably finished.*Recent Errors/s);
    }
});

test('adds nothing when the page cannot be read', async () => {
    assert.deepEqual(await asked(9, []), {});
});
