import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * Turns the game's type definitions into the pages `read_api` serves, which
 * the MCP server has built in. Run it to write them.
 *
 * There are two sets. A new player must not find out what comes later in the
 * game, so theirs leaves out every function, type and line that would say.
 */

export interface Api {
    /** What there is, for someone who doesn't know the names. */
    index: string;
    /** By name: functions like `hack` or `stock.buyStock`, groups and types. */
    pages: Record<string, string>;
}

/** Names from later in the game. Anything here is left out for new players. */
const LATE =
    /bit-?\s?node|bitverse|source-?\s?file|\bSF ?-?\d|\bBN ?-?\d|ownedSF|currentNode|lastNodeReset|singularity|bladeburner|sleeve|stanek|fragment|graft|corporation|\bgang|intelligence|red ?pill|daedalus|illuminati|covenant|fl1ght|flum3|w0r1d|d43m0n|the-cave|hacknet ?server|end-?\s?game|late[- ]game|\bhash|hashes|karma|\bheart\b|spoil|obtain this upgrade|\?{6,}/i;

/** Comments that say the thing itself is for later, not just near it. */
const ONLY_LATE = /only applicable|only accessible|requires?\b|spoil/i;

/** Types past this size are only named, and can be read by name. */
const TYPES_LIMIT = 5_000;

type Member = ts.TypeElement;

/**
 * Make the pages.
 *
 * @param source - The game's type definitions
 * @param lateGame - Whether to keep what comes later in the game
 * @returns The pages
 */
export function describeApi(source: string, lateGame: boolean): Api {
    const file = ts.createSourceFile(
        'NetscriptDefinitions.d.ts',
        source,
        ts.ScriptTarget.ESNext,
        true,
    );
    const types = new Map<string, ts.Statement>();
    for (const statement of file.statements) {
        const name = nameOf(statement);
        if (name) types.set(name, statement);
    }
    const isLate = (text: string) =>
        !lateGame
        && LATE.test(text.replaceAll('Central Intelligence Agency', ''));

    /** The comment on something, without the lines that look ahead. */
    function comment(node: ts.Node): string {
        return rawComment(node)
            .split('\n')
            .filter((line) => !isLate(line))
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

    /** Whether something is for later altogether. */
    function hidden(node: ts.Node, path = ''): boolean {
        if (isLate(path) || isLate(ownText(node))) return true;
        return rawComment(node)
            .split('\n')
            .some((line) => isLate(line) && ONLY_LATE.test(line));
    }

    /** A type as code, without the parts that are for later. */
    function code(node: ts.Node, depth = 0): string {
        const pad = '    '.repeat(depth);
        const members =
            ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)
                ? node.members
                : undefined;
        if (members) {
            const lines = members
                .filter((member) => !hidden(member))
                .map((member) => {
                    const doc = comment(member).replace(/\s*\n\s*/g, ' ');
                    const type = ts.isPropertySignature(member) && member.type;
                    const text = type
                        ? member
                              .getText()
                              .replace(type.getText(), () =>
                                  code(type, depth + 1),
                              )
                        : member.getText();
                    return `${doc && `${pad}    // ${doc}\n`}${pad}    ${text}`;
                });
            const head = ts.isInterfaceDeclaration(node)
                ? node.getText().slice(0, node.getText().indexOf('{'))
                : '';
            return `${head}{\n${lines.join('\n')}\n${pad}}`;
        }
        if (ts.isTypeAliasDeclaration(node)) {
            const params = node.typeParameters
                ?.map((param) => param.getText())
                .join(', ');
            const name = node.name.text + (params ? `<${params}>` : '');
            return `type ${name} = ${code(node.type, depth)};`;
        }
        if (ts.isUnionTypeNode(node)) {
            return node.types
                .filter((part) => !isLate(part.getText()))
                .map((part) => code(part, depth))
                .join(' | ');
        }
        return node.getText();
    }

    /** A type's page, or nothing if it's for later. */
    function typePage(name: string): string | undefined {
        const node = types.get(name);
        if (!node || isLate(name) || hiddenType(node)) return undefined;
        const doc = comment(node);
        const text = `${doc && `${doc}\n\n`}${code(node)}`;
        return isLate(text) ? undefined : text;
    }

    function hiddenType(node: ts.Node): boolean {
        return rawComment(node)
            .split('\n')
            .some((line) => isLate(line) && ONLY_LATE.test(line));
    }

    /** The types something mentions, and the ones those mention. */
    function mentioned(nodes: ts.Node[]): string[] {
        const found = new Set<string>();
        const visit = (node: ts.Node) => {
            if (ts.isIdentifier(node) && !found.has(node.text)) {
                const type = types.get(node.text);
                if (type && !API_TYPES.has(node.text) && typePage(node.text)) {
                    found.add(node.text);
                    visit(type);
                }
            }
            ts.forEachChild(node, visit);
        };
        nodes.forEach(visit);
        return [...found];
    }

    const pages: Record<string, string> = {};
    const groups: string[] = [];
    const topLevel: string[] = [];
    /** The types that the functions mention. */
    const used = new Set<string>();
    /** The interfaces that are groups of functions, not data. */
    const API_TYPES = new Set(['NS']);

    /** The group a property is, or nothing if it's a value. */
    function groupOf(member: Member): ts.InterfaceDeclaration | undefined {
        if (!ts.isPropertySignature(member) || !member.type) return undefined;
        if (!ts.isTypeReferenceNode(member.type)) return undefined;
        const type = types.get(member.type.typeName.getText());
        return type && ts.isInterfaceDeclaration(type) ? type : undefined;
    }

    function addGroup(node: ts.InterfaceDeclaration, path: string) {
        API_TYPES.add(node.name.text);
        const lines: string[] = [];
        const overloads = new Map<string, Member[]>();
        for (const member of node.members) {
            const name = member.name?.getText();
            if (!name) continue;
            const full = path ? `${path}.${name}` : name;
            const group = groupOf(member);
            // A group with a spoiler warning still has things for everyone.
            if (group ? isLate(full) : hidden(member, full)) continue;
            if (group) {
                addGroup(group, full);
                if (!pages[full]) continue;
                const about = summary(comment(group) || comment(member));
                const line = `${full}: ${about}`;
                if (path) lines.push(line);
                else groups.push(line);
                continue;
            }
            overloads.set(full, [...(overloads.get(full) ?? []), member]);
        }
        for (const [full, members] of overloads) {
            if (!path) topLevel.push(full);
            pages[full] = functionPage(full, members);
            for (const member of members) lines.push(oneLine(full, member));
        }
        if (path && lines.length > 0) {
            const about = comment(node);
            pages[path] =
                `ns.${path}${about && `: ${about}`}\n\n${lines.join('\n')}`;
        }
    }

    function functionPage(full: string, members: Member[]): string {
        const parts = members.map((member) => {
            const type = ts.isPropertySignature(member) && member.type;
            const text =
                type && ts.isTypeLiteralNode(type)
                    ? `${full}: ${code(type)}`
                    : signature(full, member);
            return `ns.${text}\n\n${comment(member)}`.trim();
        });
        const shown: string[] = [];
        const named: string[] = [];
        let size = 0;
        for (const name of mentioned(members)) {
            used.add(name);
            const page = typePage(name) ?? '';
            size += page.length;
            if (size <= TYPES_LIMIT) shown.push(page);
            else named.push(name);
        }
        if (shown.length > 0) parts.push(`Types:\n\n${shown.join('\n\n')}`);
        if (named.length > 0) {
            parts.push(`More types, to read by name: ${named.join(', ')}`);
        }
        return parts.join('\n\n');
    }

    function oneLine(full: string, member: Member): string {
        const doc = comment(member);
        const ram = /RAM cost: *([\d.]+ *GB)/.exec(doc)?.[1];
        const about = summary(doc);
        return `${signature(full, member)}${about && ` // ${about}`}${ram ? ` (${ram})` : ''}`;
    }

    const ns = types.get('NS');
    if (!ns || !ts.isInterfaceDeclaration(ns)) {
        throw new Error('the definitions have no NS interface');
    }
    addGroup(ns, '');
    // A type that only something hidden uses is a hint in itself.
    const useful = lateGame ? types.keys() : used;
    for (const name of useful) {
        if (API_TYPES.has(name) || pages[name]) continue;
        const page = typePage(name);
        if (page) pages[name] = page;
    }

    const index = [
        'Everything here can be read by name. Groups list their functions.',
        `Functions, called as \`ns.hack\` and so on:\n${topLevel.join(', ')}`,
        `Groups:\n${groups.join('\n')}`,
    ].join('\n\n');
    return { index, pages };
}

/** A function's name, parameters and result, on one line. */
function signature(full: string, member: Member): string {
    const name = member.name?.getText() ?? '';
    const rest = member.getText().slice(name.length).replace(/;$/, '');
    const line = rest.replace(/\s+/g, ' ');
    return full + line.replace(/([(<]) /g, '$1').replace(/, ([)>])/g, '$1');
}

function nameOf(statement: ts.Statement): string | undefined {
    return ts.isInterfaceDeclaration(statement)
        || ts.isTypeAliasDeclaration(statement)
        ? statement.name.text
        : undefined;
}

/** What a member or a type says itself, leaving out what's nested in it. */
function ownText(node: ts.Node): string {
    if (ts.isPropertySignature(node) && node.type) {
        const nested = node.type;
        if (ts.isTypeLiteralNode(nested) || ts.isUnionTypeNode(nested)) {
            return node.name.getText();
        }
    }
    return node.getText();
}

/** The comment on something as plain text, with links as their names. */
function rawComment(node: ts.Node): string {
    const [range] = (
        ts.getLeadingCommentRanges(
            node.getSourceFile().text,
            node.getFullStart(),
        ) ?? []
    ).slice(-1);
    if (!range) return '';
    const text = node.getSourceFile().text.slice(range.pos, range.end);
    if (!text.startsWith('/**')) return '';
    return (
        text
            .replace(/^\/\*\*|\*\/$/g, '')
            .split('\n')
            .map((line) => line.replace(/^\s*\* ?/, '').trimEnd())
            .filter((line) => !/^@(public|internal)$/.test(line.trim()))
            .join('\n')
            .replace(/\{@link\s+[^|}]*\|\s*([^}]*?)\s*\}/g, '$1')
            .replace(/\{@link\s+([^}]*?)\s*\}/g, '$1')
            // `ns.mv` means the file it moves, not the kind in `LATE`.
            .replace(/\bsource file\b/g, 'original file')
            .trim()
    );
}

/** The first sentence of a comment. */
function summary(doc: string): string {
    const [first = ''] = doc.split(/\n\s*\n|\n@/);
    const text = first.replace(/\s+/g, ' ').trim();
    if (text.startsWith('@')) return '';
    return /^.*?[.!?](?= |$)/.exec(text)?.[0] ?? text;
}

if (import.meta.main) {
    const root = new URL('../', import.meta.url);
    // One for each version of the game that people have.
    const definitions = new URL('definitions/', root);
    const api = Object.fromEntries(
        readdirSync(definitions).map((file) => {
            const source = readFileSync(new URL(file, definitions), 'utf8');
            const pages = {
                early: describeApi(source, false),
                late: describeApi(source, true),
            };
            return [file.replace('.d.ts', ''), pages];
        }),
    );
    mkdirSync(new URL('generated/', root), { recursive: true });
    writeFileSync(new URL('generated/api.json', root), JSON.stringify(api));
}
