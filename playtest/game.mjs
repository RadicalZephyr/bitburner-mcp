// Starts a game in a browser of its own, with our server connected: a new one
// just after the tutorial, or a copy of a save.
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { copySave } from './saves.mjs';

const GAME = 'https://bitburner-official.github.io/';
/** What starts Chromium, for a computer that has it somewhere else. */
const BROWSER = (process.env.BROWSER_COMMAND ?? 'chromium-browser').split(' ');

/** Where real games connect: the Remote File API's port, and ours from there. A
 * playtest must never get to them. */
const REAL_PORTS = [12525, 12526, 12527, 12528, 12529, 12530];

export const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export const SERVER = at('../mcp-server/target/release/bitburner-mcp');
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param port - For our server. The browser is 1000 above it
 * @param work - A folder for everything this leaves behind
 * @param save - An exported save to start from. It's only read
 * @returns The page, a way to type in the terminal, a way to call our tools,
 * and what it takes to connect to all of it
 */
export async function startGame(port, work, save) {
    if (REAL_PORTS.includes(port)) throw new Error(`${port} is for real games`);
    const env = {
        BITBURNER_MCP_BIND: `127.0.0.1:${port}`,
        XDG_DATA_HOME: join(work, 'data'),
        TMPDIR: work,
    };

    const debugPort = port + 1000;
    const [command, ...before] = BROWSER;
    const browser = spawn(
        command,
        [
            ...before,
            '--headless=new',
            '--no-first-run',
            '--window-size=1400,900',
            `--remote-debugging-port=${debugPort}`,
            `--user-data-dir=${join(work, 'profile')}`,
            // The question about local addresses isn't part of the page.
            '--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets',
            `--host-resolver-rules=${REAL_PORTS.flatMap((real) => [`MAP localhost:${real} ~NOTFOUND`, `MAP 127.0.0.1:${real} ~NOTFOUND`]).join(', ')}`,
            GAME,
        ],
        { stdio: 'ignore', cwd: work },
    );
    // One from an earlier run can still be there, with another build.
    execFileSync(SERVER, ['restart', '--force'], { env: { ...process.env, ...env } });
    const setup = await connect(['--tier', 'player', '--late-game'], env);
    let close = async () => {};
    const closing = [setup.close];
    const stop = async () => {
        for (const one of closing) one();
        // Stopping what started it isn't enough when it's in a container.
        await close();
        browser.kill();
    };
    try {
        const { page, terminal, closeBrowser } = await openGame(debugPort);
        close = closeBrowser;
        await page.getByRole('button', { name: 'Exit Tutorial' }).click({ timeout: 60_000 });
        if (save === undefined) {
            await openTerminal(page);
            await terminal('connect n00dles');
            await terminal('run NUKE.exe');
            await terminal('home');
        } else {
            const copy = join(work, 'save.json.gz');
            copySave(save, copy);
            await load(page, copy);
            await openTerminal(page);
        }
        await terminal(`wget http://localhost:${port}/mcp.js mcp/mcp.js`);
        await pause(1500);
        const url = `ws://localhost:${port}`;
        const run = async () => {
            await terminal(`run mcp/mcp.js ${url}`);
            await pause(500);
            for (let i = 0; i < 40; i++) {
                if ((await setup.call('player', {})).startsWith('{')) break;
                await pause(500);
            }
        };
        await run();
        /** `mcp.js` never gives back the RAM that setting things up took. */
        const restart = async () => {
            await terminal(`kill mcp/mcp.js ${url}`);
            await run();
        };
        /** A session that starts out like a new player's. */
        const newPlayer = async () => {
            const session = await connect([], env);
            closing.push(session.close);
            return session;
        };
        return { restart, env, debugPort, page, terminal, mcp: setup.call, newPlayer, stop };
    } catch (error) {
        await stop();
        throw error;
    }
}

/** Our own connection to the MCP server, for setting up and checking. */
async function connect(args, env) {
    const server = spawn(SERVER, args, {
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function request(method, params) {
        server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
        for (;;) {
            const message = JSON.parse((await lines.next()).value);
            // Anything else is a notification, like about new tools.
            if (message.id === id) return message.result;
        }
    }
    await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'playtest', version: '0' },
    });
    return {
        call: async (name, args) =>
            (await request('tools/call', { name, arguments: args })).content[0].text,
        /** Whether this session has what comes later in the game. */
        isLate: async () => {
            const { tools } = await request('tools/list', {});
            const { content } = await request('tools/call', { name: 'read_guide', arguments: {} });
            const pages = content[0].text.includes('advanced/bitnodes');
            const factions = tools.some(({ name }) => name === 'factions');
            if (pages !== factions) throw new Error(`Pages ${pages}, but tools ${factions}`);
            return pages;
        },
        close: () => server.stdin.end(),
    };
}

async function openGame(debugPort) {
    let browser;
    for (let i = 0; browser === undefined; i++) {
        try {
            browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
        } catch (error) {
            if (i > 60) throw error;
            await pause(500);
        }
    }
    const page = browser.contexts()[0].pages()[0];
    async function terminal(command) {
        const input = page.locator('#terminal-input');
        await input.fill(command, { timeout: 20_000 });
        await input.press('Enter');
        await pause(400);
    }
    async function closeBrowser() {
        const session = await browser.newBrowserCDPSession();
        await session.send('Browser.close').catch(() => {});
    }
    return { page, terminal, closeBrowser };
}

async function openTerminal(page) {
    await page.getByRole('button', { name: 'Terminal', exact: true }).first().click();
}

/** Import a save the way a player does. The game reloads with it. */
async function load(page, file) {
    await page.getByRole('button', { name: 'Options' }).first().click();
    await page.locator('input[type=file]').setInputFiles(file);
    const reloaded = page.waitForEvent('load', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Confirm' }).click({ timeout: 60_000 });
    await reloaded;
    // Not by its role, which an open box takes away.
    try {
        await page.locator('.MuiDrawer-root').first().waitFor({ timeout: 30_000 });
    } catch {
        const says = await page.evaluate(() => globalThis.document.body.innerText);
        throw new Error(`The save didn't load. The page says: ${says.slice(0, 1500)}`);
    }
    // Boxes about what happened while it was closed, and maybe more.
    for (let i = 0; i < 5; i++) {
        await pause(500);
        if ((await page.locator('.MuiModal-root:visible').count()) === 0) break;
        await page.keyboard.press('Escape');
    }
}
