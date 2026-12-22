// Starts a new game in a browser of its own, just after the tutorial, with our
// server connected.
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const GAME = 'https://bitburner-official.github.io/';
/** What starts Chromium, for a computer that has it somewhere else. */
const BROWSER = (process.env.BROWSER_COMMAND ?? 'chromium-browser').split(' ');

export const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export const SERVER = at('../mcp-server/target/release/bitburner-mcp');
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param port - For our server. The browser is 1000 above it
 * @param work - A folder for everything this leaves behind
 * @returns The page, a way to type in the terminal, a way to call our tools,
 * and what it takes to connect to all of it
 */
export async function startGame(port, work) {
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
            GAME,
        ],
        { stdio: 'ignore', cwd: work },
    );
    // One from an earlier run can still be there, with another build.
    execFileSync(SERVER, ['restart', '--force'], { env: { ...process.env, ...env } });
    const setup = await connect(['--tier', 'player'], env);
    let close = async () => {};
    const stop = async () => {
        setup.close();
        // Stopping what started it isn't enough when it's in a container.
        await close();
        browser.kill();
    };
    try {
        const { page, terminal, closeBrowser } = await openGame(debugPort);
        close = closeBrowser;
        await finishTutorial(page, terminal, port);
        for (let i = 0; i < 40; i++) {
            if ((await setup.call('player', {})).startsWith('{')) break;
            await pause(500);
        }
        return { env, debugPort, page, terminal, mcp: setup.call, stop };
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
        return JSON.parse((await lines.next()).value).result;
    }
    await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'playtest', version: '0' },
    });
    return {
        call: async (name, args) =>
            (await request('tools/call', { name, arguments: args })).content[0].text,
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

/** Leave the game as the tutorial does, but without going through it. */
async function finishTutorial(page, terminal, port) {
    await page.getByRole('button', { name: 'Exit Tutorial' }).click({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Terminal', exact: true }).first().click();
    await terminal('connect n00dles');
    await terminal('run NUKE.exe');
    await terminal('home');
    await terminal(`wget http://localhost:${port}/mcp.js mcp/mcp.js`);
    await pause(1500);
    await terminal(`run mcp/mcp.js ws://localhost:${port}`);
}
