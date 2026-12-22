// Packs what a release has: the Claude Desktop extension, and an archive with
// just the program for each system.
// node extension/pack.mjs LINUX_BINARY WINDOWS_BINARY
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MCPB = '@anthropic-ai/mcpb@2.1.2';

/** What comes with every download, and what it's called there. */
const TEXTS = [
    ['../OPTIONS.md', 'OPTIONS.md'],
    ['../LICENSE', 'LICENSE'],
    // The game's docs are built into the program.
    ['../guide/LICENSE', 'LICENSE-bitburner-docs'],
];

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
for (const [from, to] of TEXTS) cpSync(at(from), `${folder}/${to}`);

const mcpb = (...args) => execFileSync('npx', ['--yes', MCPB, ...args], { stdio: 'inherit' });
mcpb('validate', `${folder}/manifest.json`);
mcpb('pack', folder, at(`dist/bitburner-mcp-${version}.mcpb`));
rmSync(folder, { recursive: true });

// For every other app. A tar file, unlike a zip, always keeps the program
// executable.
for (const [system, binary, name, command, options] of [
    ['linux-x64', linux, 'bitburner-mcp', 'tar', ['-czf', '.tar.gz']],
    ['windows-x64', windows, 'bitburner-mcp.exe', 'zip', ['-qr', '.zip']],
]) {
    const archive = `bitburner-mcp-${version}-${system}`;
    mkdirSync(at(`dist/${archive}`));
    cpSync(binary, at(`dist/${archive}/${name}`));
    chmodSync(at(`dist/${archive}/${name}`), 0o755);
    for (const [from, to] of TEXTS) cpSync(at(from), at(`dist/${archive}/${to}`));
    const [flags, extension] = options;
    execFileSync(command, [flags, archive + extension, archive], { cwd: at('dist'), stdio: 'inherit' });
    rmSync(at(`dist/${archive}`), { recursive: true });
}
