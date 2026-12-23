// Checks `factions`, and waiting for reputation, in the real game. No models.
// node playtest/factions.mjs SAVE-IN-BITNODE-4 [SAVE-WITHOUT-ACCESS]
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause, startGame } from './game.mjs';

const [withAccess, without] = process.argv.slice(2);
assert.ok(withAccess, 'It needs a save in BitNode 4');

async function inGame(port, save, check) {
    const work = mkdtempSync(join(tmpdir(), 'factions-'));
    const game = await startGame(port, work, save);
    try {
        await check(game.mcp, game);
    } finally {
        await game.stop();
    }
}

/** Whether a new player's session gets to the late game by itself. */
async function becomesLate({ newPlayer }) {
    const session = await newPlayer();
    for (let i = 0; i < 16; i++) {
        if (await session.isLate()) return true;
        await pause(500);
    }
    return false;
}

async function allowed(mcp, game) {
    assert.equal(await becomesLate(game), true);
    assert.match(await mcp('list_files', { filter: 'mcp/' }), /late_game\.json/);
    const ram = async () => JSON.parse(await mcp('run_code', { code: "return ns.getServerUsedRam('home')" })).value;
    const before = await ram();
    const text = await mcp('factions', { augmentations: true });
    const { factions, augmentations, work, waitingToBeInstalled } = JSON.parse(text);
    console.log(JSON.stringify({ factions, work, waitingToBeInstalled, sold: augmentations.length, first: augmentations[0] }, null, 1));
    console.log(`${text.length} characters, prerequisites missing: ${augmentations.filter((one) => one.needsFirst).length}`);
    assert.ok(factions.length > 0 && augmentations.length > 0);
    assert.equal(await ram(), before, 'the RAM should come back');

    const { name, reputation } = factions[0];
    const code = `
        const s = ns.singularity;
        const [name] = ${JSON.stringify([name])};
        return { reputation: Math.round(s.getFactionRep(name)), favor: s.getFactionFavor(name) + s.getFactionFavorGain(name) };`;
    const direct = JSON.parse(await mcp('run_code', { code })).value;
    // It grows a little by itself in between.
    const close = (a, b) => Math.abs(a - b) <= 0.01 * b + 0.1;
    assert.ok(close(direct.reputation, reputation), `${direct.reputation}, not ${reputation}`);
    assert.ok(close(direct.favor, factions[0].favorAfterInstall), `${direct.favor}`);

    const there = await mcp('wait_until', { faction: name, reputation_above: 0, max_minutes: 0.2 });
    assert.match(there, /"happened":\["reputation_above"\]/);
    const never = await mcp('wait_until', { faction: name, reputation_above: 1e15, max_minutes: 0.1 });
    assert.match(never, /"happened":\[\]/);
    console.log(never);
    console.log(await mcp('factions', { names: ['Cybersec'] }));
}

async function refused(mcp, game) {
    assert.equal(await becomesLate(game), false);
    for (const [tool, args] of [
        ['factions', {}],
        ['wait_until', { faction: 'CyberSec', reputation_above: 1, max_minutes: 0.1 }],
    ]) {
        const text = await mcp(tool, args);
        console.log(`${tool} without access: ${text}`);
        assert.match(text, /`screen`/);
    }
}

const results = await Promise.allSettled([
    inGame(12761, withAccess, allowed),
    without && inGame(12762, without, refused),
]);
for (const { reason } of results) if (reason) console.error(reason);
process.exit(results.some(({ status }) => status === 'rejected') ? 1 : 0);
