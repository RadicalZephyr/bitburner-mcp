// Checks what the `screen` tool says about pages of the real game. No models.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause, startGame } from './game.mjs';

const SCRIPT = `/** @param {NS} ns */
export async function main(ns) {
    while (true) {
        await ns.hack("n00dles");
    }
}
`;

const work = mkdtempSync(join(tmpdir(), 'playtest-screen-'));
const { page, terminal, mcp, stop } = await startGame(12890, work);
page.setDefaultTimeout(5000);
const menu = (name) => page.getByRole('button', { name, exact: true }).first().click();

async function check(what, ...expected) {
    await pause(700);
    const text = await mcp('screen', {});
    console.log(`\n=== ${what}\n${text}`);
    assert.doesNotMatch(text, /source-file/i, 'something hidden came through');
    for (const pattern of expected) assert.match(text, pattern);
}

try {
    await mcp('write_file', { path: 'steal.js', content: SCRIPT });
    await terminal('run steal.js');
    await page.locator('#terminal-input').fill('run stea');
    await check('Terminal', /^Page: Terminal$/m, /Running script with 1 thread/, /^Input line: "run stea", not entered yet, and the cursor is in it$/m);

    await page.locator('#terminal-input').fill('');
    await page.locator('#terminal-input').blur();
    await check('Terminal, clicked away', /^Input line: empty, and the cursor is not in it/m);

    await terminal('tail steal.js');
    await terminal('nano steal.js');
    await page.locator('.monaco-editor').first().waitFor();
    await check('Editor under a log window', /^Page: Script Editor$/m, /^Log window open: steal\.js.*covers/m, /^The log of steal\.js says:\n.*hack: Executing on 'n00dles'/m, /^home:\/steal\.js, saved/m);

    await page.getByTitle('Minimize').click();
    await check('A minimized log window', /^Log window open: steal\.js, minimized/m);
    await page.getByTitle('Close window').click();
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('// hello');
    await check('Editor with a change', /^home:\/steal\.js, has changes that are not saved, cursor on line 7$/m, /^4 {10}await ns\.hack/m, /^7 {2}\/\/ hello$/m);

    await menu('City');
    await page.locator('[aria-label="Rothman University"]').first().click();
    await check('University', /^Page: City$/m, /Study Computer Science/);
    await page.getByText('Study Computer Science').click();
    await check('Focused on studying', /^Page: work in progress/, /You are currently studying Computer Science/);
    await page.getByText('Do something else').click();
    await menu('Stats');
    await check('Stats, while studying', /^Page: Stats$/m, /^In the corner: HP 10 \/ 10, Money \$.*, Hack \d/m, /^In the background: You are studying Computer Science/m);

    await page.getByRole('button', { name: 'Options' }).first().click();
    await page.getByRole('button', { name: 'Repeat Tutorial' }).click();
    await check('A box', /^A box is open over the game:\n.*tutorial/i, /^Buttons: .*Cancel/m);
    console.log('\nAll as expected.');
} finally {
    await stop();
}
process.exit(0);
