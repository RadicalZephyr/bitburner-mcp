// Checks `install` in the real game: it buys something, installs it, and comes
// back. No models.
// node playtest/install.mjs SAVE-IN-BITNODE-4
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause, startGame } from './game.mjs';

const [save] = process.argv.slice(2);
assert.ok(save, 'It needs a save in BitNode 4, with money for an augmentation');

const buy = `
const s = ns.singularity;
for (const faction of ns.getPlayer().factions) {
    if (s.purchaseAugmentation(faction, 'NeuroFlux Governor')) return faction;
}`;
const factions = async (mcp) => JSON.parse(await mcp('factions', {}));

const work = mkdtempSync(join(tmpdir(), 'playtest-install-'));
const game = await startGame(12871, work, save);
const { page, mcp, newPlayer } = game;
try {
    assert.match(await mcp('install', {}), /nothing to install/);
    console.log('ok: nothing to install');

    console.log(`bought from ${JSON.parse(await mcp('run_code', { code: buy })).value}`);
    const content = "export async function main(ns) { ns.disableLog('ALL'); ns.print('hello ' + ns.args[0]); await ns.sleep(60000); }";
    await mcp('write_file', { path: 'after.js', content });

    const refused = mcp('install', {});
    await page.getByText('Install them now?').waitFor({ timeout: 10_000 });
    console.log(await page.locator('.MuiModal-root').last().innerText());
    await page.getByRole('button', { name: 'No', exact: true }).click();
    assert.match(await refused, /they said no/);
    assert.deepEqual((await factions(mcp)).waitingToBeInstalled, { 'NeuroFlux Governor': 1 });
    console.log('ok: a no installs nothing');

    const began = Date.now();
    const installed = mcp('install', { then: 'after.js', args: ['again'], wait_seconds: 1 });
    await page.getByText('Install them now?').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Yes', exact: true }).click();
    const report = await installed;
    console.log(`${((Date.now() - began) / 1000).toFixed(1)}s: ${report.slice(0, 700)}`);
    const { installed: names, multipliers, then } = JSON.parse(report);
    assert.deepEqual(names, { 'NeuroFlux Governor': 1 });
    assert.ok(multipliers.hacking[1] > multipliers.hacking[0]);
    assert.equal(then.running, true);
    assert.deepEqual(then.log, ['hello again']);
    // The bridge mustn't come back and take over.
    await pause(7000);
    assert.match(await mcp('player', {}), /^\{/);
    assert.equal(await (await newPlayer()).isLate(), true);
    console.log('ok: a yes installs, comes back, and starts the script');
} finally {
    await game.stop();
}
process.exit(0);
