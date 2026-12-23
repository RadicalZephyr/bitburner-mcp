import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    createScreen,
    describe,
    look,
    type Seen,
} from '../src/tools/screen.ts';

const NOTHING: Seen = { dialogs: [], windows: [] };

/** Enough of an element: its text, whether it shows, and what's in it. */
function element(
    text: string,
    inside: Record<string, unknown[]> = {},
    visible = true,
): Element {
    const find = (selector: string) => inside[selector] ?? [];
    return {
        innerText: text,
        checkVisibility: () => visible,
        children: find('children'),
        contains: (other: unknown) => find('children').includes(other),
        querySelector: (selector: string) => find(selector)[0] ?? null,
        querySelectorAll: find,
    } as unknown as Element;
}

function page(parts: Element[], dialogs: Element[] = []): Document {
    return {
        getElementById: (id: string) =>
            id === 'root' ? element('', { children: parts }) : null,
        querySelectorAll: () => dialogs,
    } as unknown as Document;
}

const menu = element('Terminal\nCity', {
    '[class*="active"]': [element('City')],
});

/** A page of the game next to its menu. */
const withMenu = (text: string) => {
    const side = element('', { children: [menu] });
    return element('', {
        '.MuiDrawer-root': [menu],
        children: [side, element(text)],
    });
};

test('says which page it is and what is on it', () => {
    const screen = createScreen(() =>
        page([withMenu('Sector-12\n\n\nTravel')]),
    );

    assert.equal(screen({}), 'Page: City\n\nSector-12\nTravel');
});

test('names a page without its number in the menu', () => {
    const numbered = element('', {
        '[class*="active"]': [element('22\nAugmentations')],
    });
    const main = element('', {
        '.MuiDrawer-root': [numbered],
        children: [element('', { children: [numbered] }), element('Install')],
    });
    const screen = createScreen(() => page([main]));

    assert.equal(screen({}), 'Page: Augmentations\n\nInstall');
});

test('names a page that is not in the menu by its heading', () => {
    const nothing = element('Terminal\nCity');
    const list = element('Back\nFaction Augmentations - CyberSec', {
        h4: [element('Faction Augmentations - CyberSec')],
    });
    const main = element('', {
        '.MuiDrawer-root': [nothing],
        children: [element('', { children: [nothing] }), list],
    });
    const screen = createScreen(() => page([main]));

    assert.match(
        String(screen({})),
        /^Page: Faction Augmentations - CyberSec\n\nBack/,
    );
});

test('shows the tutorial, which is where the corner was', () => {
    const see = (box: string) =>
        createScreen(() => page([element(box), withMenu('Sector-12')]))({});

    assert.equal(
        see('Tutorial\n\nWelcome to Bitburner!\nNext\nExit Tutorial'),
        "Page: City\n\nThe tutorial's box says:\nWelcome to Bitburner!\nNext\nExit Tutorial\n\nSector-12",
    );
    assert.match(String(see('Tutorial')), /collapsed/);
});

test('knows when the menu and the corner are gone', () => {
    const corner = element('Overview\nHP');

    assert.equal(look(page([element('...')])).bare, true);
    assert.equal(look(page([corner, element('You are studying')])).bare, false);
    assert.equal(look(page([withMenu('Sector-12')])).bare, false);
});

test('leaves out what is hidden', () => {
    const secret = 'Click on this to upgrade your Source-File -1!';
    const screen = createScreen(() =>
        page(
            [element(secret, {}, false), withMenu('Sector-12')],
            [element(secret, {}, false)],
        ),
    );

    assert.equal(screen({}), 'Page: City\n\nSector-12');
});

/** The corner with the player's stats, and some rows of its table. */
function overview(...rows: string[]): Element {
    let last: Element | null = null;
    for (const row of rows) {
        last = Object.assign(element(row), { previousElementSibling: last });
    }
    const focus = Object.assign(element('Focus'), {
        closest: () => ({ previousElementSibling: last }),
    });
    const text = ['Overview', 'HP', ...rows].join('\n');
    const stat = (...cells: string[]) =>
        element('', { children: cells.map((cell) => element(cell)) });
    return element(text, {
        button: rows.length > 0 ? [focus] : [],
        tr: [stat('HP ', '10 / 10'), stat('', ''), stat('Money', '$1.262k')],
    });
}

test('says what they are doing in the background', () => {
    const see = (corner: Element) =>
        createScreen(() => page([corner, withMenu('Sector-12')]))({});

    assert.equal(
        see(overview('You are studying Computer Science', '12 seconds')),
        'Page: City\nIn the corner: HP 10 / 10, Money $1.262k\nIn the background: You are studying Computer Science, 12 seconds\n\nSector-12',
    );
    assert.equal(
        see(overview()),
        'Page: City\nIn the corner: HP 10 / 10, Money $1.262k\n\nSector-12',
    );
    assert.match(String(see(element('Overview'))), /can't tell/);
});

test('a page it does not know still gives its text', () => {
    const screen = createScreen(() => page([element('Something new')]));

    assert.equal(screen({}), 'Page: unknown\n\nSomething new');
});

test('says that work hides the menu', () => {
    const work =
        'You are attempting to shoplift\nDo something else simultaneously';
    const screen = createScreen(() => page([element(work)]));

    assert.match(String(screen({})), /^Page: work in progress, which hides/);
});

test('puts a box that is in the way first', () => {
    const text = describe({
        ...NOTHING,
        page: 'Terminal',
        dialogs: [{ text: 'Allow it?', buttons: ['Yes', 'No'] }],
        terminal: { lines: ['[home /]>'], typed: '', line: 'ready' },
    });

    assert.equal(
        text,
        'A box is open over the game:\nAllow it?\nButtons: Yes, No\n\nPage: Terminal\n\n[home /]>\n\nInput line: empty, and the cursor is in it',
    );
});

test('shows the editor with its cursor, and what covers it', () => {
    const text = describe({
        ...NOTHING,
        page: 'Script Editor',
        windows: [
            { title: 'steal.js', covers: true, lines: ['hacked it'] },
            { title: 'other.js', covers: false },
        ],
        editor: {
            file: 'home:/steal.js',
            saved: false,
            lines: [
                { number: '9', text: 'while (true) {' },
                { number: '10', text: '    await ns.hack("n00dles");' },
            ],
            cursor: '10',
        },
    });

    assert.equal(
        text,
        [
            'Page: Script Editor',
            'Log window open: steal.js, which covers part of where they type and catches the clicks there',
            'Log window open: other.js, minimized, so its text is hidden',
            '',
            'The log of steal.js says:',
            'hacked it',
            '',
            'home:/steal.js, has changes that are not saved, cursor on line 10',
            ' 9  while (true) {',
            '10      await ns.hack("n00dles");',
        ].join('\n'),
    );
});

test('only shows the end of the terminal, and what is typed', () => {
    const lines = Array.from({ length: 45 }, (_, i) => `line ${i}`);

    const text = describe({
        ...NOTHING,
        terminal: { lines, typed: 'run', line: 'ready' },
    });

    assert.match(text, /\(5 lines above this\)\nline 5\n/);
    assert.match(
        text,
        /line 44\n\nInput line: "run", not entered yet, and the cursor is in it$/,
    );
});

test('says whether typing goes to the terminal', () => {
    const see = (input: object, active: boolean) => {
        const field = Object.assign(element(''), input);
        const parts: Record<string, Element> = {
            root: element('', { children: [withMenu('')] }),
            terminal: element('[home /]>'),
            'terminal-input': field,
        };
        const screen = createScreen(
            () =>
                ({
                    getElementById: (id: string) => parts[id] ?? null,
                    querySelectorAll: () => [],
                    activeElement: active ? field : null,
                }) as unknown as Document,
        );
        return String(screen({})).split('\n').at(-1);
    };

    assert.equal(
        see({ value: '' }, true),
        'Input line: empty, and the cursor is in it',
    );
    assert.match(see({ value: 'ls' }, false) ?? '', /"ls", not .* not in it/);
    assert.match(see({ value: '', disabled: true }, false) ?? '', /no typing/);
});

test('reads a log window, and says when it is minimized', () => {
    const see = (text: string, inside: Record<string, unknown[]> = {}) => {
        const log = element(text, {
            '[title="Close window"]': [{}],
            ...inside,
        });
        const screen = createScreen(() => page([withMenu('Sector-12'), log]));
        return screen({});
    };

    assert.equal(
        see('steal.js \n\nhack: one\nhack: two'),
        'Page: City\nLog window open: steal.js\n\nThe log of steal.js says:\nhack: one\nhack: two\n\nSector-12',
    );
    assert.equal(
        see('steal.js', { '[title="Expand"]': [{}] }),
        'Page: City\nLog window open: steal.js, minimized, so its text is hidden\n\nSector-12',
    );
    assert.match(String(see('steal.js')), /The log of steal.js is empty/);
});

test('only shows the end of a long log', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `try ${i}`);
    lines.push('x'.repeat(500));

    const text = describe({
        ...NOTHING,
        windows: [{ title: 'steal.js', covers: false, lines }],
    });

    assert.match(text, /says: \(6 lines above this\)\ntry 6\n/);
    assert.ok(text.length < 500);
});

test('says when a page is cut off', () => {
    const text = describe({ ...NOTHING, text: 'x'.repeat(5000) });

    assert.ok(text.length < 4100);
    assert.match(text, /There is more on this page/);
});
