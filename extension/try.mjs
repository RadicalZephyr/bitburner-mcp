// Unpacks the extension in dist/ and starts it like Claude Desktop does, then
// checks that it answers and that a game could download its script.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const PORT = 12599;

const dist = fileURLToPath(new URL('dist/', import.meta.url));
const file = readdirSync(dist).find((name) => name.endsWith('.mcpb'));
assert.ok(file, 'there is no .mcpb in dist/');
const folder = mkdtempSync(join(tmpdir(), 'bitburner-mcp-'));
// Windows' tar reads zip files too, and only this one does.
if (process.platform === 'win32') {
    const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
    execFileSync(tar, ['-xf', join(dist, file), '-C', folder]);
} else {
    execFileSync('unzip', ['-q', join(dist, file), '-d', folder]);
}

const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
const { platform_overrides: overrides, ...usual } = manifest.server.mcp_config;
const { command, args } = { ...usual, ...overrides[process.platform] };
const server = spawn(command.replace('${__dirname}', folder), args, {
    env: { ...process.env, BITBURNER_MCP_BIND: `127.0.0.1:${PORT}` },
    stdio: ['pipe', 'pipe', 'inherit'],
});
const giveUp = setTimeout(() => {
    console.error('no answer in 30 seconds');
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
assert.equal(serverInfo.version, manifest.version);
send({ method: 'notifications/initialized' });

const { tools } = await request(2, 'tools/list', {});
assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    manifest.tools.map((tool) => tool.name).sort(),
);

const response = await fetch(`http://localhost:${PORT}/mcp.js`);
assert.equal(response.status, 200);
assert.match(await response.text(), new RegExp(`^// bitburner-mcp ${manifest.version}\\+`));

server.stdin.end();
const code = await new Promise((resolve) => server.on('exit', resolve));
assert.equal(code, 0);
clearTimeout(giveUp);
console.log(`${file} works on ${process.platform}`);
process.exit(0);
