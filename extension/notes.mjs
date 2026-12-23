// Prints the notes for a release: how to install it, and what CHANGELOG.md says
// about that version.
// node extension/notes.mjs VERSION
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const [version] = process.argv.slice(2);
const [, ...sections] = read('../CHANGELOG.md').split(/^## /m);
const section = sections.find((text) => text.startsWith(`[${version}]`));
if (section === undefined) {
    console.error(`CHANGELOG.md has no section for ${version}.`);
    process.exit(1);
}
const changes = section
    .split('\n')
    .slice(1)
    // The addresses at the end belong to the whole file.
    .filter((line) => !/^\[[^\]]+\]: /.test(line))
    .join('\n')
    // GitHub shows every line break in release notes.
    .replace(/(?<=\S)\n {2}(?=\S)/g, ' ')
    .trim();
console.log(`${read('INSTALL.md').trim()}\n\n## What's changed\n\n${changes}`);
