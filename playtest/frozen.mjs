// Checks in the real game what we say when a script freezes it, and that the
// way back works. No models.
// node playtest/frozen.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause, startGame } from './game.mjs';

const NO_SCRIPTS = 'https://bitburner-official.github.io/?noScripts';

const script = (body) => `export async function main(ns) {\n${body}\n}\n`;
/** Keep the page busy, without a gap. */
const busy = (ms) => `for (const end = Date.now() + ${ms}; Date.now() < end; );`;

const checks = {
    async 'refused before it freezes'({ mcp }) {
        const loop = (rest) => script(`while (true) {\nif (ns.getServerMoneyAvailable('n00dles') > 100000) {\nawait ns.hack('n00dles');\n}${rest}\n}`);
        const saved = await mcp('write_file', { path: 'money.js', content: loop('') });
        assert.match(saved, /"path":"money\.js"/);
        const refused = await mcp('run_script', { path: 'money.js' });
        console.log(refused);
        assert.match(refused, /wasn't started.*loop in line 2.*in line 4/s);
        assert.doesNotMatch(await mcp('servers', { hosts: ['home'] }), /money\.js/);

        await mcp('write_file', { path: 'money.js', content: loop(" else {\nawait ns.grow('n00dles');\n}"), replace: true });
        assert.match(await mcp('run_script', { path: 'money.js', wait_seconds: 0 }), /"pid":\d/);
        await pause(3000);
        assert.match(await mcp('player', {}), /^\{/);
    },
    async 'an endless loop, and the way back'({ page, mcp, url }) {
        await mcp('write_file', { path: 'bad.js', content: script('await ns.sleep(5000);\n// @ignore-infinite\nwhile (true) {}') });
        assert.match(await mcp('run_script', { path: 'bad.js', wait_seconds: 0 }), /"running":true/);
        // So that the script is in the save, like it is a minute later.
        await page.locator('[aria-label="save game"]').click();
        await pause(5000);

        const began = Date.now();
        const error = await mcp('run_script', { path: 'other.js' });
        assert.match(error, /isn't responding.*wasn't sent, and nothing happened.*`bad\.js`/s);
        assert.ok(error.includes(NO_SCRIPTS), error);
        assert.ok(Date.now() - began < 20_000);
        // It waits for longer, and by then there's little doubt.
        const stuck = await mcp('stop_script', { path: 'bad.js' });
        assert.match(stuck, /for 2 minutes.*loop that never pauses/s);
        console.log(stuck);

        // What the player does.
        const next = await page.context().newPage();
        const closing = Date.now();
        await page.close();
        // It takes the browser a moment to end a page that's stuck.
        let gone = '';
        for (let i = 0; i < 40 && !gone.includes("isn't connected"); i++) {
            await pause(500);
            gone = await mcp('player', {});
        }
        console.log(`gone ${(Date.now() - closing) / 1000}s after closing the tab: ${gone}`);
        assert.match(gone, /isn't connected.*probably restarting it/s);
        await next.goto(NO_SCRIPTS);
        await next.getByRole('button', { name: 'Terminal', exact: true }).first().click({ timeout: 30_000 });
        // Longer than the script would take to freeze it again.
        await pause(7000);
        const input = next.locator('#terminal-input');
        await input.fill(`run mcp/mcp.js ${url}`, { timeout: 10_000 });
        await input.press('Enter');
        let answer = '';
        for (let i = 0; i < 20 && !answer.startsWith('{'); i++) {
            await pause(500);
            answer = await mcp('player', {});
        }
        assert.match(answer, /^\{/);
        const scripts = await mcp('servers', { hosts: ['home'] });
        assert.doesNotMatch(scripts, /bad\.js/);
        assert.match(await mcp('read_file', { path: 'bad.js' }), /while \(true\) \{\}/);
    },
    async 'frozen for a while'({ mcp }) {
        await mcp('write_file', { path: 'long.js', content: script(`await ns.sleep(1000);\n${busy(25_000)}`) });
        await mcp('run_script', { path: 'long.js', wait_seconds: 0 });
        await pause(1500);
        assert.match(await mcp('player', {}), /isn't responding.*may only be busy/s);
        // It waits for longer, and gets through.
        assert.match(await mcp('stop_script', { path: 'long.js' }), /"stopped":/);
        assert.match(await mcp('player', {}), /^\{/);
    },
    async 'very slow'({ mcp }) {
        await mcp('write_file', { path: 'heavy.js', content: script(`await ns.sleep(1000);\nwhile (true) {\n${busy(20_000)}\nawait ns.sleep(20);\n}`) });
        await mcp('run_script', { path: 'heavy.js', wait_seconds: 0 });
        await pause(1500);
        assert.match(await mcp('player', {}), /may only be busy/);
        // It has answered by then, and is busy again.
        await pause(8000);
        const slow = await mcp('player', {});
        assert.match(slow, /It's slow, and not stuck: it has been silent for \d+ seconds/);
        console.log(slow);
        assert.match(await mcp('stop_script', { path: 'heavy.js' }), /"stopped":1/);
    },
    async 'slow, but alive'({ mcp }) {
        await mcp('write_file', { path: 'slow.js', content: script(`while (true) {\n${busy(4000)}\nawait ns.sleep(20);\n}`) });
        await mcp('run_script', { path: 'slow.js', wait_seconds: 0 });
        assert.match(await mcp('player', {}), /^\{/);
        assert.match(await mcp('stop_script', { path: 'slow.js' }), /"stopped":1/);
    },
};

const results = await Promise.all(
    Object.entries(checks).map(async ([name, check], i) => {
        const port = 12910 + i;
        const game = await startGame(port, mkdtempSync(join(tmpdir(), 'playtest-frozen-')));
        try {
            await check({ ...game, url: `ws://localhost:${port}` });
            console.log(`ok: ${name}`);
            return true;
        } catch (error) {
            console.log(`FAILED: ${name}: ${String(error).slice(0, 1500)}`);
            return false;
        } finally {
            await Promise.race([game.stop(), pause(5000)]);
        }
    }),
);
process.exit(results.every(Boolean) ? 0 : 1);
