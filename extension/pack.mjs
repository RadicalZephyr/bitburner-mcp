// Packs the Claude Desktop extension: node extension/pack.mjs LINUX_BINARY WINDOWS_BINARY
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MCPB = '@anthropic-ai/mcpb@2.1.2';

const [linux, windows] = process.argv.slice(2);
if (!windows) throw new Error('Give the Linux binary, then the Windows one.');

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const json = (path) => JSON.parse(readFileSync(at(path), 'utf8'));

const { version } = json('../ingame/package.json');
const manifest = {
    ...json('manifest.json'),
    version,
    // What the extension's page lists. Not the one that needs a folder option.
    tools: json('../tools.json')
        .filter((tool) => tool.needs === undefined)
        .map(({ name, annotations }) => ({ name, description: annotations.title })),
};

const folder = at('dist/unpacked');
rmSync(at('dist'), { recursive: true, force: true });
mkdirSync(`${folder}/server`, { recursive: true });
writeFileSync(`${folder}/manifest.json`, JSON.stringify(manifest, null, 2));
cpSync(linux, `${folder}/server/bitburner-mcp`);
cpSync(windows, `${folder}/server/bitburner-mcp.exe`);
// Files lose this on their way between CI jobs.
chmodSync(`${folder}/server/bitburner-mcp`, 0o755);
cpSync(at('../OPTIONS.md'), `${folder}/OPTIONS.md`);
cpSync(at('../LICENSE'), `${folder}/LICENSE`);
// The game's docs are built into the binaries.
cpSync(at('../guide/LICENSE'), `${folder}/LICENSE-bitburner-docs`);

const mcpb = (...args) => execFileSync('npx', ['--yes', MCPB, ...args], { stdio: 'inherit' });
mcpb('validate', `${folder}/manifest.json`);
mcpb('pack', folder, at(`dist/bitburner-mcp-${version}.mcpb`));
rmSync(folder, { recursive: true });
