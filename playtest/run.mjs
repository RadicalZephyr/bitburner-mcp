// Lets a model that can only use a browser play the game, with the help of
// another that only has our MCP server, and writes down what they say.
// node playtest/run.mjs SCENARIO... (see scenarios.mjs), or all of them.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { scenarios } from './scenarios.mjs';

const GAME = 'https://bitburner-official.github.io/';
const PLAYER = process.env.PLAYER ?? 'claude-haiku-5-5';
const ANALYST = process.env.ANALYST ?? 'claude-sonnet-5-6';
/** What starts Chromium, for a computer that has it somewhere else. */
const BROWSER = (process.env.BROWSER_COMMAND ?? 'chromium-browser').split(' ');
/** Dollars for one scenario that doesn't have its own number, and how often the
 * two may write to each other. */
const BUDGET = Number(process.env.BUDGET ?? 0.8);
const MAX_ROUNDS = 14;
/** How the player says that it waits, and the most minutes it can. */
const WAIT = /\bWAIT (\d+)\b/;
const MAX_WAIT = 5;

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const SERVER = at('../mcp-server/target/release/bitburner-mcp');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PLAYER_PROMPT = `You play the part of someone who is new to the game Bitburner and is playing it in a web browser. You are not good with computers and have never programmed. You have a helper in another app, a chat. The helper can't see your screen.

How this works:
- Everything you write is sent to the helper as a chat message, and their answer is the next message you get. So write only what this person would type, in the first person, one to three short sentences.
- Before you write, use the browser to do what the helper asked, exactly as they said it, and look at what happens. The game is already open. Never go to another page.
- You only know what is on the screen and what the helper told you. If you happen to know more about programming or this game, don't use it, don't hint at it, and don't fix or work out anything yourself.
- Say what you see in your own simple words. Don't quote long texts unless the helper asks for exact words. Don't offer details that seem unimportant to this person.
- If the helper's instructions don't match your screen, say so. If you don't understand a word, ask.
- If you have to wait for something in the game, end your message with WAIT and a number of minutes, like WAIT 3. You get the helper's answer first, and then the time passes before you look again.
- If the game asks you a question in a box, answer it like this person would.
- When your problem is gone and you've seen that for yourself, write a last message that ends with the word DONE. If you'd have given up by now, end it with GIVING UP.

Your situation: `;

const INTERVIEW = `The conversation is over, and this is from the people who make your tools. The person's situation was arranged by us.

Answer from this conversation only, briefly and concretely:
1. What did you have to ask the person that you'd rather have looked up in the game yourself?
2. What did you guess, or get wrong, because you couldn't see it?
3. Which tool results were missing something, confusing, or more than you needed?
4. Which one thing, if you could see it or do it, would have helped the most?

If something wasn't a problem, say so. Don't invent wishes.`;

/** Everything one run needs, and what has to be stopped afterwards. */
async function play(name, port, results) {
    const scenario = scenarios[name];
    const folder = join(results, name);
    const work = mkdtempSync(join(tmpdir(), `playtest-${name}-`));
    for (const path of [folder, join(work, 'cwd'), join(work, 'data/bitburner-mcp')]) {
        mkdirSync(path, { recursive: true });
    }
    // Asking about this is tested already.
    writeFileSync(
        join(work, 'data/bitburner-mcp/play_style.json'),
        '{"programming": "never", "scripts": "write them with me"}',
    );
    const log = (who, text) => {
        appendFileSync(join(folder, 'chat.md'), `## ${who}\n\n${text}\n\n`);
        console.log(`[${name}] ${who}: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
    };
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
    let cost = 0;
    try {
        const { page, terminal } = await openGame(debugPort);
        await finishTutorial(page, terminal, port);
        const game = { mcp: setup.call, terminal };
        for (let i = 0; i < 40; i++) {
            if ((await setup.call('player', {})).startsWith('{')) break;
            await pause(500);
        }
        await scenario.setUp(game);
        // What setting it up left behind would only confuse them.
        await terminal('clear');

        const analyst = new Model(ANALYST, join(work, 'cwd'), join(folder, 'analyst.jsonl'), {
            prompt: 'You are Claude, a helpful assistant made by Anthropic, chatting with a person in a desktop app.',
            server: { bitburner: { command: SERVER, args: ['--may-ask', 'player'], env } },
        });
        const player = new Model(PLAYER, join(work, 'cwd'), join(folder, 'player.jsonl'), {
            prompt: PLAYER_PROMPT + scenario.player,
            server: {
                browser: {
                    command: process.execPath,
                    args: [
                        at('node_modules/@playwright/mcp/cli.js'),
                        `--cdp-endpoint=http://127.0.0.1:${debugPort}`,
                        `--output-dir=${work}`,
                    ],
                },
            },
            // Everything that isn't looking, clicking and typing.
            without: ['evaluate', 'run_code', 'run_code_unsafe', 'navigate', 'navigate_back', 'tabs', 'close', 'console_messages', 'network_request', 'network_requests', 'file_upload', 'drop', 'emulate_media'].map(
                (tool) => `mcp__browser__browser_${tool}`,
            ),
        });

        const began = Date.now();
        const over = () =>
            player.cost + analyst.cost > (scenario.dollars ?? BUDGET)
            || (scenario.minutes !== undefined && Date.now() - began > scenario.minutes * 60_000);
        let said = await player.say('(Look at the game, and then write your first message to the helper.)');
        log('Player', said);
        let rounds = 1;
        for (; !/DONE|GIVING UP/.test(said) && !over(); rounds++) {
            if (scenario.minutes === undefined && rounds > MAX_ROUNDS) break;
            const answer = await analyst.say(said.replace(WAIT, '').trim());
            log('Analyst', answer);
            // The game goes on in real time, and the models are much faster.
            const minutes = Math.min(Number(WAIT.exec(said)?.[1] ?? 0), MAX_WAIT);
            await pause(minutes * 60_000);
            const passed = minutes > 0 ? `(${minutes} minutes have passed since you wrote.)\n\n` : '';
            said = await player.say(passed + answer);
            log('Player', said);
        }
        // This uses our own tools, which can fail like they do for the analyst.
        const solved = await scenario.solved(game).catch((error) => `couldn't tell: ${error}`);
        await page.screenshot({ path: join(folder, 'end.png') });
        log('Interview', await analyst.say(INTERVIEW));
        cost = player.cost + analyst.cost;
        const summary = {
            name,
            truth: scenario.truth,
            solved,
            ended: /DONE/.test(said) ? 'done' : /GIVING UP/.test(said) ? 'gave up' : 'cut off',
            rounds,
            minutes: Number(((Date.now() - began) / 60_000).toFixed(1)),
            dollars: Number(cost.toFixed(2)),
            tools: analyst.calls,
        };
        writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary, null, 4));
        console.log(JSON.stringify(summary));
    } finally {
        setup.close();
        browser.kill();
    }
}

/** One side of the conversation. Each message goes on in the same session. */
class Model {
    cost = 0;
    /** The tools it called, in order. */
    calls = [];
    #session = randomUUID();
    #started = false;

    constructor(model, cwd, transcript, { prompt, server, without = [] }) {
        Object.assign(this, { model, cwd, transcript, prompt, server, without });
    }

    async say(text) {
        const [name] = Object.keys(this.server);
        const args = [
            '-p', text,
            this.#started ? '--resume' : '--session-id', this.#session,
            '--model', this.model,
            '--mcp-config', JSON.stringify({ mcpServers: this.server }),
            '--strict-mcp-config',
            '--setting-sources', '',
            '--system-prompt', this.prompt,
            '--allowedTools', `mcp__${name}`,
            '--disallowedTools', [...this.without, 'Bash,Read,Edit,Write,WebSearch,WebFetch,Glob,Grep,Agent,Skill'].join(','),
            '--max-turns', '40',
            '--output-format', 'stream-json', '--verbose',
        ];
        this.#started = true;
        const child = spawn('claude', args, { cwd: this.cwd, stdio: ['ignore', 'pipe', 'inherit'] });
        const giveUp = setTimeout(() => child.kill(), 300_000);
        let result = '(no answer)';
        for await (const line of createInterface({ input: child.stdout })) {
            appendFileSync(this.transcript, `${line}\n`);
            const message = JSON.parse(line);
            if (message.type === 'assistant') {
                for (const part of message.message.content) {
                    if (part.type === 'tool_use' && part.name.startsWith(`mcp__${name}`)) {
                        this.calls.push(part.name.split('__').at(-1));
                    }
                }
            }
            if (message.type === 'result') {
                this.cost += message.total_cost_usd;
                result = message.result ?? `(${message.subtype})`;
            }
        }
        clearTimeout(giveUp);
        return result;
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
    return { page, terminal };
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

const names = process.argv.slice(2);
if (names.length === 0) names.push(...Object.keys(scenarios));
for (const name of names) {
    if (!(name in scenarios)) throw new Error(`There is no scenario called ${name}.`);
}
const results = at(`results/${new Date().toISOString().slice(0, 16).replace(':', '')}`);
mkdirSync(results, { recursive: true });
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: at('.') });
writeFileSync(join(results, 'about.txt'), `commit ${commit}player ${PLAYER}\nanalyst ${ANALYST}\n`);
const runs = names.map((name, i) =>
    play(name, 12810 + i, results).catch((error) => console.error(`[${name}] FAILED`, error)),
);
await Promise.all(runs);
console.log(`The conversations are in ${results}`);
process.exit(0);
