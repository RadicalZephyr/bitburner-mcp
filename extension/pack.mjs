// Packs what a release has: the Claude Desktop extension, and an archive for
// each system with the program. The archives are Agent Plugins too
// (https://agent-plugins.org), which have no way to choose a program by system.
// node extension/pack.mjs LINUX_BINARY WINDOWS_BINARY
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MCPB = '@anthropic-ai/mcpb@2.1.2';

/** The oldest version of the format, for the most apps. */
const PLUGIN_SCHEMAS = 'https://agent-plugins.org/schemas/1.0.0';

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

const plugin = {
    $schema: `${PLUGIN_SCHEMAS}/plugin.schema.json`,
    name: manifest.name,
    version,
    description: manifest.description,
    author: manifest.author,
    repository: manifest.repository.url,
    license: manifest.license,
};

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
    // Plugins have no settings, so they get the default for that option.
    const { args: all } = manifest.server.mcp_config;
    const setting = all.findIndex((arg) => arg.startsWith('${user_config.'));
    const args = all.toSpliced(setting - 1, 2);
    const mcp = {
        $schema: `${PLUGIN_SCHEMAS}/mcp.schema.json`,
        mcpServers: { bitburner: { type: 'stdio', command: `./${name}`, args } },
    };
    writeFileSync(at(`dist/${archive}/plugin.json`), JSON.stringify(plugin, null, 2));
    writeFileSync(at(`dist/${archive}/mcp.json`), JSON.stringify(mcp, null, 2));
    const [flags, extension] = options;
    execFileSync(command, [flags, archive + extension, archive], { cwd: at('dist'), stdio: 'inherit' });
    rmSync(at(`dist/${archive}`), { recursive: true });
}
