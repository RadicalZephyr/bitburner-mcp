// Unpacks what's in dist/ for this system, the extension and the plugin, and
// starts each like an app does. Then it checks that it answers and that a game
// could download its script.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const PORT = 12599;

const windows = process.platform === 'win32';
const dist = fileURLToPath(new URL('dist/', import.meta.url));

/** Unpack the file that ends with this, and return its name and the folder. */
function unpack(ending) {
    const file = readdirSync(dist).find((name) => name.endsWith(ending));
    assert.ok(file, `there is no ${ending} in dist/`);
    const folder = mkdtempSync(join(tmpdir(), 'bitburner-mcp-'));
    if (windows || ending.endsWith('.tar.gz')) {
        // Windows' own tar reads zip files too. Others don't.
        const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
        execFileSync(tar, ['-xf', join(dist, file), '-C', folder]);
    } else {
        execFileSync('unzip', ['-q', join(dist, file), '-d', folder]);
    }
    return [file, folder];
}

const json = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));

const [extension, extensionFolder] = unpack('.mcpb');
const { version, tools: listed, server: described } = json(extensionFolder, 'manifest.json');
const names = listed.map((tool) => tool.name).sort();
const { platform_overrides: overrides, ...usual } = described.mcp_config;
const { command, args: given } = { ...usual, ...overrides[process.platform] };
const args = given.map((arg) => arg.replace('${user_config.ask_before_install}', 'true'));
await check(extension, command.replace('${__dirname}', extensionFolder), args, PORT);
// An update deletes the old version, and the daemon is still running now. The
// retries are for Windows, which takes a moment to let go of a program.
rmSync(extensionFolder, { recursive: true, maxRetries: 5, retryDelay: 200 });
console.log(`${extension} can be replaced`);

const [archive, archiveFolder] = unpack(windows ? '-windows-x64.zip' : '-linux-x64.tar.gz');
const plugin = join(archiveFolder, archive.replace(/\.(zip|tar\.gz)$/, ''));
assert.equal(json(plugin, 'plugin.json').version, version);
const { bitburner } = json(plugin, 'mcp.json').mcpServers;
await check(archive, join(plugin, bitburner.command), bitburner.args, PORT + 1);
process.exit(0);

async function check(what, command, args, port) {
    const server = spawn(command, args, {
        env: { ...process.env, BITBURNER_MCP_BIND: `127.0.0.1:${port}` },
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    const giveUp = setTimeout(() => {
        console.error(`no answer from ${what} in 30 seconds`);
        server.kill();
        process.exit(1);
    }, 30_000);

    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    async function request(id, method, params) {
        send({ id, method, params });
        const response = JSON.parse((await lines.next()).value);
        assert.equal(response.id, id);
        assert.ok(response.result, JSON.stringify(response));
        return response.result;
    }

    const { serverInfo } = await request(1, 'initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'try', version: '0' },
    });
    // A build that isn't a release says which one it is after a plus.
    assert.equal(serverInfo.version.split('+')[0], version);
    send({ method: 'notifications/initialized' });

    const { tools } = await request(2, 'tools/list', {});
    assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        names,
    );

    const response = await fetch(`http://localhost:${port}/mcp.js`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), new RegExp(`^// bitburner-mcp ${version}\\+`));

    server.stdin.end();
    const code = await new Promise((resolve) => server.on('exit', resolve));
    assert.equal(code, 0);
    clearTimeout(giveUp);
    console.log(`${what} works on ${process.platform}`);
}
