// Lets a model that can only use a browser play the game, with the help of
// another that only has our MCP server, and writes down what they say.
// node playtest/run.mjs SCENARIO... (see scenarios.mjs), or all of them.
// SCENARIO:FILE starts from an exported save.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Beginner, HANDS_PROMPT } from './beginner.mjs';
import { SERVER, at, pause, startGame } from './game.mjs';
import { scenarios } from './scenarios.mjs';

const PLAYER = process.env.PLAYER ?? 'claude-haiku-5-5';
/** A small model in Ollama that decides for the player, who then only clicks. */
const BEGINNER = process.env.BEGINNER;
const ANALYST = process.env.ANALYST ?? 'claude-sonnet-5-6';
/** Dollars for one scenario that doesn't have its own number, and how often the
 * two may write to each other. */
const BUDGET = Number(process.env.BUDGET ?? 0.8);
const MAX_ROUNDS = 14;
/** How the player says that it waits, and the most minutes it can. */
const WAIT = /\bWAIT (\d+)\b/;
const MAX_WAIT = 5;

const PLAYER_PROMPT = `You play the part of someone who is new to the game Bitburner and is playing it in a web browser. You are not good with computers and have never programmed. You have a helper in another app, a chat. The helper isn't in the room with you.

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
async function play(asked, port, results) {
    const [scenario, save] = parse(asked);
    const name = save === undefined ? asked : `later-${basename(save).split('.')[0].replace('bitburnerSave_', '')}`;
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
    const { env, debugPort, page, stop, restart, ...game } = await startGame(port, work, save);
    let cost = 0;
    try {
        await scenario.setUp(game);
        await restart();
        // What setting it up left behind would only confuse them.
        await game.terminal('clear');

        const analyst = ANALYST === 'fixed' ? new Fixed(scenario.helper ?? []) : new Model(ANALYST, join(work, 'cwd'), join(folder, 'analyst.jsonl'), {
            prompt: 'You are Claude, a helpful assistant made by Anthropic, chatting with a person in a desktop app.',
            server: { bitburner: { command: SERVER, args: ['--may-ask', 'player', ...(scenario.options ?? [])], env } },
        });
        const hands = new Model(PLAYER, join(work, 'cwd'), join(folder, 'player.jsonl'), {
            prompt: BEGINNER ? HANDS_PROMPT : PLAYER_PROMPT + scenario.player,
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

        const player = BEGINNER ? new Beginner(BEGINNER, scenario.player, hands, join(folder, 'beginner.jsonl')) : hands;

        const began = Date.now();
        const over = () =>
            analyst.isDone
            || player.cost + analyst.cost > (scenario.dollars ?? BUDGET)
            || (scenario.minutes !== undefined && Date.now() - began > scenario.minutes * 60_000);
        let said = await player.say('(Look at the game, and then write your first message to the helper.)');
        log('Player', said);
        let rounds = 1;
        let falseAlarms = 0;
        // This uses our own tools, which can fail like they do for the analyst.
        const solved = () => scenario.solved(game).catch((error) => `couldn't tell: ${error}`);
        for (; !/DONE|GIVING UP/.test(said) && !over(); rounds++) {
            if (scenario.minutes === undefined && rounds > MAX_ROUNDS) break;
            const answer = await analyst.say(said.replace(WAIT, '').trim());
            log('Analyst', answer);
            // The game goes on in real time, and the models are much faster.
            const minutes = Math.min(Number(WAIT.exec(said)?.[1] ?? 0), MAX_WAIT);
            await pause(minutes * 60_000);
            const passed = minutes > 0 ? `(${minutes} minutes have passed since you wrote.)\n\n` : '';
            said = await player.say(passed + answer);
            // A beginner can think that it works when it doesn't. Not everything
            // has a solution to check, and then they decide.
            if (/DONE/.test(said) && (await solved()) === false) {
                said = said.replace('DONE', '').trim();
                falseAlarms++;
            }
            log('Player', said);
        }
        await page.screenshot({ path: join(folder, 'end.png') });
        log('Interview', await analyst.say(INTERVIEW));
        cost = player.cost + analyst.cost;
        const summary = {
            name,
            truth: scenario.truth,
            solved: await solved(),
            falseAlarms,
            ended: /DONE/.test(said) ? 'done' : /GIVING UP/.test(said) ? 'gave up' : 'cut off',
            rounds,
            minutes: Number(((Date.now() - began) / 60_000).toFixed(1)),
            dollars: Number(cost.toFixed(2)),
            tools: analyst.calls,
        };
        writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary, null, 4));
        console.log(JSON.stringify(summary));
    } finally {
        await stop();
    }
}

/** A helper that says the same whatever happens, to try out a player. */
class Fixed {
    cost = 0;
    calls = [];
    #messages;

    constructor(messages) {
        this.#messages = [...messages];
    }

    async say() {
        return this.#messages.shift() ?? '(nothing left to say)';
    }

    get isDone() {
        return this.#messages.length === 0;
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

/** The scenario, and the save it starts from. */
function parse(asked) {
    const [name, save] = asked.split(/:(.*)/s);
    const scenario = scenarios[name];
    if (scenario === undefined) throw new Error(`There is no scenario called ${name}.`);
    if (name === 'later' && !save) throw new Error('later needs a save, like later:some.json.gz');
    return [scenario, save];
}

const names = process.argv.slice(2);
if (names.length === 0) names.push(...Object.keys(scenarios).filter((name) => name !== 'later'));
names.forEach(parse);
const results = at(`results/${new Date().toISOString().slice(0, 16).replace(':', '')}`);
mkdirSync(results, { recursive: true });
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: at('.') });
writeFileSync(join(results, 'about.txt'), `commit ${commit}player ${BEGINNER ? `${BEGINNER}, clicking by ` : ''}${PLAYER}\nanalyst ${ANALYST}\n`);
const runs = names.map((name, i) =>
    play(name, 12810 + i, results).catch((error) => console.error(`[${name}] FAILED`, error)),
);
await Promise.all(runs);
console.log(`The conversations are in ${results}`);
process.exit(0);
