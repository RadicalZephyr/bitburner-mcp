// Checks in the real game what's left when it stops `mcp.js`. No models.
// node playtest/bridge.mjs [SAVE-BEFORE-AN-INSTALL [SAVE-BEFORE-A-BITNODE-ENDS]]
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause, startGame } from './game.mjs';

const [beforeInstall, beforeEnd] = process.argv.slice(2);
const GONE = /^Bitburner isn't connected/;
const BRIDGE = /only `screen` works right now/;

const menu = (page, name) => page.locator('.MuiDrawer-root').getByText(name, { exact: true }).click();

/** Ask until it's what we expect. The bridge takes a moment to connect. */
async function until(mcp, tool, expected, seconds = 12) {
    let text = '';
    for (let i = 0; i < seconds * 2; i++) {
        text = await mcp(tool, {});
        if (expected.test(text)) return text;
        await pause(500);
    }
    assert.fail(`${tool} never said ${expected}, but: ${text.slice(0, 600)}`);
}

const checks = {
    async 'stopped by hand'({ terminal, mcp, url, newPlayer }) {
        // A new game: it's neither the late game, nor does it cost more to know.
        const servers = await mcp('servers', { hosts: ['home'] });
        const [, used] = servers.match(/"usedByMcp":([\d.]+)/) ?? assert.fail(servers);
        console.log(`mcp.js uses ${used}GB in a new game, after \`servers\``);
        assert.ok(used < 3.1, 'It paid for `ns.run`');
        assert.equal(await (await newPlayer()).isLate(), false);
        await terminal(`kill mcp/mcp.js ${url}`);
        await pause(4000);
        await until(mcp, 'screen', GONE);
    },
    async 'the tutorial, and back'({ page, terminal, mcp, url }) {
        await menu(page, 'Options');
        await page.getByRole('button', { name: 'Repeat Tutorial' }).click();
        await page.getByRole('button', { name: 'Confirm' }).click();
        await until(mcp, 'screen', /The tutorial's box says:\nWelcome to Bitburner/);
        assert.match(await mcp('player', {}), BRIDGE);
        await page.getByRole('button', { name: 'Exit Tutorial' }).click();
        await terminal(`run mcp/mcp.js ${url}`);
        await until(mcp, 'player', /^\{/);
        // The bridge mustn't come back and take over.
        await pause(7000);
        assert.match(await mcp('player', {}), /^\{/);
        await terminal(`kill mcp/mcp.js ${url}`);
        await pause(4000);
        await until(mcp, 'screen', GONE);
    },
};
if (beforeInstall) {
    checks['an install, and starting again after the next reset'] = async ({ page, terminal, mcp, url }) => {
        await menu(page, 'Augmentations');
        await page.getByRole('button', { name: 'Install Augmentations' }).click();
        await until(mcp, 'screen', /You slowly drift to sleep/);
        assert.match(await mcp('player', {}), BRIDGE);
        // Nobody has allowed it to come back by itself.
        await pause(8000);
        assert.match(await mcp('player', {}), BRIDGE);

        await page.keyboard.press('Escape');
        await terminal(`run mcp/mcp.js ${url}`);
        await until(mcp, 'screen', /May it start itself again next time\?/);
        await page.getByRole('button', { name: 'Yes' }).click();
        await until(mcp, 'player', /^\{/);

        // A level to lose.
        await menu(page, 'City');
        await page.locator('[aria-label="Rothman University"]').first().click();
        await page.getByText('Study Computer Science').click();
        await until(mcp, 'screen', /Hack ([5-9]|\d\d)/, 30);
        await page.getByText('Do something else').click();
        await menu(page, 'Options');
        await page.getByText('Soft Reset', { exact: true }).click();
        await page.getByRole('button', { name: 'Confirm' }).click();
        await until(mcp, 'screen', /Hack [12],/);
        await until(mcp, 'player', /^\{/, 25);
        await pause(4000);
        assert.doesNotMatch(await mcp('screen', {}), /May it start/);
        await terminal(`kill mcp/mcp.js ${url}`);
        await pause(6000);
        await until(mcp, 'screen', GONE);
    };
}
if (beforeEnd) {
    checks['the end of a BitNode'] = async ({ page, terminal, mcp, restart, newPlayer }) => {
        const session = await newPlayer();
        // As if they had said yes to the question. It's read at the start.
        const allow = "ns.write('mcp/restart.json', '{\"allowed\": true}', 'w');";
        await mcp('run_code', { code: allow });
        await restart();
        const { rows } = JSON.parse(await mcp('servers', {}));
        const from = new Map(rows.map(([host, before]) => [host, before]));
        const path = [];
        for (let host = 'w0r1d_d43m0n'; host !== 'home'; host = from.get(host)) path.unshift(host);
        for (const host of path) await terminal(`connect ${host}`);
        await terminal('backdoor');
        assert.equal(await session.isLate(), false);
        await until(mcp, 'screen', /^Page: unknown\n\n.*(ERROR|\|)/s, 25);
        assert.match(await mcp('player', {}), BRIDGE);
        const portal = page.locator('[aria-label^="BitNode-4"]').first();
        await portal.waitFor({ timeout: 30_000 });
        // The bridge looks every five seconds. `mcp.js` isn't back yet.
        await pause(6000);
        assert.match(await mcp('player', {}), BRIDGE);
        assert.equal(await session.isLate(), true);
        await portal.click({ timeout: 30_000 });
        await page.getByText(/^Enter BN4/).click({ timeout: 10_000 });
        await until(mcp, 'player', /^\{/, 30);
        await pause(1500);
        assert.equal(await session.isLate(), true);
    };
}

const saves = {
    'an install, and starting again after the next reset': beforeInstall,
    'the end of a BitNode': beforeEnd,
};
const results = await Promise.all(
    Object.entries(checks).map(async ([name, check], i) => {
        const port = 12850 + i;
        const work = mkdtempSync(join(tmpdir(), 'playtest-bridge-'));
        const game = await startGame(port, work, saves[name]);
        try {
            await check({ ...game, url: `ws://localhost:${port}` });
            console.log(`ok: ${name}`);
            return true;
        } catch (error) {
            console.log(`FAILED: ${name}: ${String(error).slice(0, 900)}`);
            return false;
        } finally {
            await game.stop();
        }
    }),
);
process.exit(results.every(Boolean) ? 0 : 1);
