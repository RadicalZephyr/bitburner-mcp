import type { Tool } from '../connection.ts';

/** How much of the terminal to return. */
const TERMINAL_LINES = 40;
/** How much of a log window to return, and how much of a line in it. */
const LOG_LINES = 15;
const LOG_WIDTH = 200;
/** How much of a page that we don't treat specially. */
const MAX_TEXT = 4_000;

/** The button that brings the menu back while they're focused on work. */
const UNFOCUS = 'Do something else simultaneously';
const FOCUSED = `work in progress, which hides the menu until they click "${UNFOCUS}" or stop`;

/** What's on the screen, as far as someone helping the player needs it. */
export interface Seen {
    /** What's highlighted in the menu. It isn't there while they focus on work. */
    page?: string | undefined;
    /** What the tutorial's box says. It's where the numbers usually are. */
    tutorial?: string | undefined;
    /** Whether the game has hidden both the menu and the corner. */
    bare?: boolean;
    /** The numbers in the corner. They can be a moment behind the game's own. */
    stats?: string | undefined;
    /** Whether this is where they pick a BitNode, after finishing one. */
    bitverse?: boolean;
    /** What they're doing in the background, in the game's words. */
    doing?: string | undefined;
    /** Boxes over everything else. */
    dialogs: { text: string; buttons: string[] }[];
    windows: LogWindow[];
    terminal?: Terminal | undefined;
    editor?: Editor | undefined;
    /** The text of any other page. */
    text?: string | undefined;
}

export interface LogWindow {
    title: string;
    /** Whether it's over what the player types in. */
    covers: boolean;
    /** What it says, or nothing when it's minimized. */
    lines?: string[] | undefined;
}

export interface Terminal {
    lines: string[];
    /** What's on the line that they type in. */
    typed: string;
    /** Whether typing goes there. `busy` is while a command is running. */
    line: 'ready' | 'not clicked' | 'busy';
}

export interface Editor {
    file: string;
    saved: boolean;
    /** Only the lines that are in view. */
    lines: { number: string; text: string }[];
    cursor?: string | undefined;
}

/**
 * Make the tool that says what the player sees.
 *
 * @param open - Gets the game's page
 * @returns The tool
 */
export function createScreen(open: () => Document = openPage): Tool {
    return () => describe(look(open()));
}

/**
 * The page the game runs in. The game charges 25GB for its usual name, but it
 * doesn't look inside strings. Players do this too, and this only reads.
 */
export function openPage(): Document {
    return Reflect.get(globalThis, 'document') as Document;
}

/**
 * Read the page. Only what's visible, because the page has hidden parts that
 * players aren't meant to know about.
 */
export function look(page: Document): Seen {
    const root = page.getElementById('root');
    if (root === null) throw new Error("The game's page isn't there.");
    const parts = [...root.children].filter(isVisible);
    const isWindow = (part: Element) =>
        part.querySelector('[title="Close window"]') !== null;
    const windows = parts.filter(isWindow);
    const corner = (title: RegExp) =>
        parts.find(
            (part) =>
                title.test(textOf(part))
                && part.querySelector('.MuiDrawer-root') === null,
        );
    const overview = corner(/^\s*Overview\b/);
    const tutorial = corner(/^\s*Tutorial\b/);
    const main = parts.find(
        (part) =>
            part !== overview && part !== tutorial && !windows.includes(part),
    );
    const menu = main?.querySelector('.MuiDrawer-root');
    // Next to the menu, or everything when there's none.
    const content = menu
        ? [...(main?.children ?? [])].filter((part) => !part.contains(menu))
        : [...(main ? [main] : [])];

    const editor = main?.querySelector('.monaco-editor') ?? null;
    const input = page.getElementById('terminal-input');
    const typing = editor ?? input;
    const seen: Seen = {
        page: menu ? pageName(menu, content) : undefined,
        stats: statsIn(overview),
        tutorial:
            tutorial && tidy(textOf(tutorial)).split('\n').slice(1).join('\n'),
        bare: !menu && !overview && !tutorial,
        bitverse:
            !menu
            && [...page.querySelectorAll('[aria-label^="BitNode-"]')].some(
                isVisible,
            ),
        doing: activity(overview),
        dialogs: [...page.querySelectorAll('.MuiModal-root')]
            .filter(isVisible)
            .map((dialog) => ({
                text: tidy(textOf(dialog)),
                buttons: [...dialog.querySelectorAll('button')]
                    .map(textOf)
                    .filter((name) => name !== ''),
            }))
            .filter(({ text }) => text !== ''),
        windows: windows.map((part) => readLog(part, typing)),
    };
    const terminal = page.getElementById('terminal');
    const text = tidy(content.map(textOf).join('\n'));
    if (editor !== null) {
        seen.editor = readEditor(editor, text);
    } else if (terminal !== null) {
        const lines = tidy(textOf(terminal)).split('\n');
        seen.terminal = { lines, ...readInput(page, input) };
    } else {
        seen.text = text;
        if (!menu && text.includes(UNFOCUS)) seen.page = FOCUSED;
    }
    return seen;
}

function readLog(part: Element, typing: Element | null): LogWindow {
    // The title bar comes first, and its buttons have no text.
    const [title = '', ...lines] = tidy(textOf(part)).split('\n');
    const minimized = part.querySelector('[title="Expand"]') !== null;
    return {
        title,
        covers: typing !== null && overlap(part, typing),
        lines: minimized ? undefined : lines,
    };
}

function readInput(
    page: Document,
    input: HTMLElement | null,
): Pick<Terminal, 'typed' | 'line'> {
    const { value = '', disabled = false } = (input
        ?? {}) as Partial<HTMLInputElement>;
    if (disabled) return { typed: value, line: 'busy' };
    const ready = input !== null && page.activeElement === input;
    return { typed: value, line: ready ? 'ready' : 'not clicked' };
}

/**
 * What's highlighted in the menu, without the number that can be in front of
 * it. Some pages aren't in the menu, but they have a heading.
 */
function pageName(menu: Element, content: Element[]): string | undefined {
    const active = tidy(textOf(menu.querySelector('[class*="active"]')));
    if (active !== '') return active.split('\n').at(-1);
    const headings = content.map((part) => textOf(part.querySelector('h4')));
    return tidy(headings.join('\n')).split('\n')[0];
}

/**
 * What the game says they're doing. That's in the overview in the corner, in the
 * two rows of a table before the one with the "Focus" button.
 */
function activity(overview: Element | undefined): string | undefined {
    if (overview === undefined) return undefined;
    if (!/\bHP\b/.test(textOf(overview))) {
        return "can't tell, because the overview in the corner is closed";
    }
    const focus = [...overview.querySelectorAll('button')].find(
        (button) => textOf(button).trim() === 'Focus',
    );
    const details = focus?.closest('tr')?.previousElementSibling;
    const header = details?.previousElementSibling;
    const text = tidy(`${textOf(header)}\n${textOf(details)}`);
    return text.replaceAll('\n', ', ') || undefined;
}

/** Like "Money $1.262k", from the rows of the overview that have two cells. */
function statsIn(overview: Element | undefined): string | undefined {
    const rows = [...(overview?.querySelectorAll('tr') ?? [])]
        .map((row) => [...row.children].map((cell) => tidy(textOf(cell))))
        .map((cells) => cells.filter((text) => text !== ''))
        .filter((cells) => cells.length === 2);
    return rows.map((cells) => cells.join(' ')).join(', ') || undefined;
}

function readEditor(editor: Element, around: string): Editor {
    const top = (part: Element) =>
        Number.parseFloat((part as HTMLElement).style.top) || 0;
    const rows = (selector: string) =>
        [...editor.querySelectorAll(selector)].sort((a, b) => top(a) - top(b));
    // The numbers are in a column of their own.
    const numbers = rows('.margin-view-overlays > div').map(textOf);
    const lines = rows('.view-line').map((line, i) => ({
        number: numbers[i] ?? '',
        // The editor uses another kind of space.
        text: textOf(line).replaceAll('\u00a0', ' '),
    }));
    const file = (editor.getAttribute('data-uri') ?? '')
        .replace(/^memory:/, '')
        .replace('/', ':/');
    return {
        file,
        // The tab gets a star when something isn't saved.
        saved: !around.replaceAll('* ', '*').includes(`*${file}`),
        lines,
        cursor:
            textOf(editor.querySelector('.active-line-number')) || undefined,
    };
}

function isVisible(element: Element): boolean {
    return element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
    });
}

/** The visible text. For something hidden, `innerText` would be all of it. */
function textOf(element: Element | null | undefined): string {
    if (!element || !isVisible(element)) return '';
    return (element as HTMLElement).innerText.trimEnd();
}

/** Without the empty lines, which are most of some pages. */
function tidy(text: string): string {
    return text
        .split('\n')
        .map((line) => line.replaceAll('\t', ' ').trimEnd())
        .filter((line) => line.trim() !== '')
        .join('\n');
}

function overlap(one: Element, other: Element): boolean {
    const a = one.getBoundingClientRect();
    const b = other.getBoundingClientRect();
    return (
        a.left < b.right
        && b.left < a.right
        && a.top < b.bottom
        && b.top < a.bottom
    );
}

const LINE = {
    ready: 'and the cursor is in it',
    'not clicked': 'and the cursor is not in it, so typing does nothing',
    busy: 'and it takes no typing until the running command is done',
};

/** Put it in words, with what's in the player's way first. */
export function describe(seen: Seen): string {
    const parts: string[] = [];
    for (const { text, buttons } of seen.dialogs) {
        const choices =
            buttons.length > 0 ? `\nButtons: ${buttons.join(', ')}` : '';
        parts.push(`A box is open over the game:\n${text}${choices}`);
    }

    const about = [`Page: ${seen.page || 'unknown'}`];
    if (seen.stats) about.push(`In the corner: ${seen.stats}`);
    if (seen.doing) about.push(`In the background: ${seen.doing}`);
    for (const { title, covers, lines } of seen.windows) {
        const small = lines ? '' : ', minimized, so its text is hidden';
        const where = covers
            ? ', which covers part of where they type and catches the clicks there'
            : '';
        about.push(`Log window open: ${title}${small}${where}`);
    }
    parts.push(about.join('\n'));
    if (seen.tutorial !== undefined) {
        parts.push(
            seen.tutorial
                ? `The tutorial's box says:\n${seen.tutorial}`
                : "The tutorial's box is there, but it's collapsed.",
        );
    }
    for (const { title, lines } of seen.windows) {
        if (lines) parts.push(describeLog(title, lines));
    }

    if (seen.editor) parts.push(describeEditor(seen.editor));
    if (seen.terminal) {
        const { lines, typed, line } = seen.terminal;
        const left = lines.length - TERMINAL_LINES;
        const above = left > 0 ? `(${left} lines above this)\n` : '';
        // Also when it's empty, or nobody could tell that they typed nothing.
        const entered = `\n\nInput line: ${typed ? `"${typed}", not entered yet` : 'empty'}, ${LINE[line]}`;
        parts.push(above + lines.slice(-TERMINAL_LINES).join('\n') + entered);
    }
    if (seen.text) {
        const cut = seen.text.length > MAX_TEXT;
        parts.push(
            seen.text.slice(0, MAX_TEXT)
                + (cut ? '\n(There is more on this page.)' : ''),
        );
    }
    return parts.join('\n\n');
}

function describeLog(title: string, lines: string[]): string {
    if (lines.length === 0) return `The log of ${title} is empty.`;
    const left = lines.length - LOG_LINES;
    const above = left > 0 ? ` (${left} lines above this)` : '';
    const end = lines.slice(-LOG_LINES).map((line) => line.slice(0, LOG_WIDTH));
    return `The log of ${title} says:${above}\n${end.join('\n')}`;
}

function describeEditor({ file, saved, lines, cursor }: Editor): string {
    const state = saved ? 'saved' : 'has changes that are not saved';
    const where = cursor ? `, cursor on line ${cursor}` : '';
    const width = Math.max(0, ...lines.map(({ number }) => number.length));
    const code = lines.map(({ number, text }) =>
        `${number.padStart(width)}  ${text}`.trimEnd(),
    );
    return `${file}, ${state}${where}\n${code.join('\n')}`;
}
