// A player that isn't as clever as the models we help it with. A small model on
// this computer decides what to do and what to write. It's bad at clicking, so
// another one does that for it, to the letter.
import { appendFileSync } from 'node:fs';

const OLLAMA = process.env.OLLAMA ?? 'http://127.0.0.1:12990';
/** What it does before it writes to the helper again, at most. */
const MAX_STEPS = 4;
/** How many of its own thoughts and sights it remembers. */
const MEMORY = 16;

const WHO = `You play a person who is new to the computer game Bitburner. You are not good with computers and have never programmed. You skim long messages, and you often miss a detail or don't know a word. A helper in a chat app tells you what to do. The helper isn't in the room with you. You only know what the helper wrote and what you see in the game.

Your situation: `;

/** What to tell the model that clicks. */
export const HANDS_PROMPT = `You are the hands and eyes of a person who plays the game Bitburner in a web browser. They tell you what they do, and you do exactly that with the browser, and then tell them what they see.

- Do it to the letter, also when it's a mistake. Type exactly the text they give, typos included. Don't correct it, and don't add steps. If the game answers with an error, leave it at that.
- Take a new snapshot before you do it, and another one afterwards. The refs in an old snapshot don't work any more. When a browser tool fails, that's your problem and not theirs: take a new snapshot and do it again, and never mention refs, snapshots or tools to them.
- Text goes into the input line of the terminal, unless they say otherwise. That's \`#terminal-input\`, and it's cleared before you type.
- If it can't be done, like a button that isn't on the screen, do nothing and say that it isn't there.
- Then say what's on the screen now, in two to five plain sentences: what changed, any error word for word, and any box that is open. When they look at a list or a page, say what's on it.
- Only say what you see. Never explain, advise, or guess at the reason for something.
- The game is already open. Never go to another page.`;

const DO = 'do something in the game';
const WAIT = 'wait a few minutes';
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
/** Apart, because small models say that they type, and then not what. */
const ACTION = {
    how: { type: 'string', enum: ['I click on', 'I type this and press Enter:', 'I change this in the script:', 'I look at'] },
    what: { type: 'string', minLength: 1 },
};
const FIRST = object(ACTION);
const NEXT = object({
    next: { type: 'string', enum: [DO, 'write to the helper', WAIT] },
    ...ACTION,
});
const CHAT = object({
    message: { type: 'string' },
    state: { type: 'string', enum: ['I still need the helper', 'my problem is solved', 'I give up'] },
});
/** What the rest of the playtest looks for in a message. */
const SIGNS = { 'my problem is solved': '\n\nDONE', 'I give up': '\n\nGIVING UP' };

export class Beginner {
    #memory = [];

    /**
     * @param model - A model that Ollama has
     * @param situation - Who they are in this scenario, and what they want
     * @param hands - Has `say`, which does something in the game and says what it sees
     * @param transcript - A file for what it decides
     */
    constructor(model, situation, hands, transcript) {
        Object.assign(this, { model, situation, hands, transcript });
    }

    get cost() {
        return this.hands.cost;
    }

    /** What it writes after reading a message, and doing something about it. */
    async say(message) {
        let waits = false;
        if (this.#memory.length === 0) {
            await this.#act('I look at the screen.');
        } else {
            this.#remember('user', `The helper wrote:\n\n${message}`);
        }
        // Given the choice, small models write that they did it, and didn't.
        const first = await this.#think(
            'What is the first thing you do in the game now? Only one thing. In `what`, only the name of what you click on, or the exact text that you type.',
            FIRST,
        );
        await this.#act(`${first.how} ${first.what}`);
        for (let i = 1; i < MAX_STEPS; i++) {
            const { next, how, what } = await this.#think(
                "What next? Do one more thing in the game that the helper asked for and you haven't done yet. Or write to the helper, if you did it all, are stuck or have a question. Or wait, if the helper said that something takes minutes.",
                NEXT,
            );
            waits = next === WAIT;
            if (next !== DO) break;
            await this.#act(`${how} ${what}`);
        }
        const { message: text, state } = await this.#think(
            'Write your next chat message to the helper: one to three short sentences, only what this person would type. You did only what is above, and saw only what is above. Say what you saw, or what confuses you. Your problem is only solved if you saw that for yourself.',
            CHAT,
        );
        this.#remember('assistant', `I wrote to the helper: ${text}`);
        return text + (SIGNS[state] ?? (waits ? '\n\nWAIT 3' : ''));
    }

    async #act(what) {
        this.#remember('assistant', `I do this in the game: ${what}`);
        this.#remember('user', `What you see now:\n\n${await this.hands.say(what)}`);
    }

    #remember(role, content) {
        this.#memory.push({ role, content });
        this.#memory.splice(0, this.#memory.length - MEMORY);
        appendFileSync(this.transcript, `${JSON.stringify({ role, content })}\n`);
    }

    async #think(question, format) {
        // Small models get stuck in a loop now and then, and Ollama stops them.
        for (let tries = 1; ; tries++) {
            try {
                return await this.#ask(question, format);
            } catch (error) {
                if (tries === 3) throw error;
            }
        }
    }

    async #ask(question, format) {
        const response = await fetch(`${OLLAMA}/api/chat`, {
            method: 'POST',
            body: JSON.stringify({
                model: this.model,
                stream: false,
                format,
                options: { num_ctx: 8192, num_predict: 400, temperature: 0.8 },
                messages: [
                    { role: 'system', content: WHO + this.situation },
                    ...this.#memory,
                    { role: 'user', content: question },
                ],
            }),
            signal: AbortSignal.timeout(180_000),
        });
        if (!response.ok) throw new Error(`Ollama: ${await response.text()}`);
        return JSON.parse((await response.json()).message.content);
    }
}
