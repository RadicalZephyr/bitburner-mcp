import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { NS } from '@ns';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { gameTools } from '../src/tools/index.ts';
import { player } from '../src/tools/player.ts';

const skills = {
    hacking: 10,
    strength: 1,
    defense: 1,
    dexterity: 1,
    agility: 1,
    charisma: 1,
};

function nsWithIntelligence(intelligence: number): NS {
    const all = {
        money: 1000,
        hp: { current: 10, max: 10 },
        skills: { ...skills, intelligence },
        exp: { hacking: 500 },
        mults: { hacking: 1 },
        city: 'Sector-12',
        location: 'Travel Agency',
        jobs: {},
        factions: ['CyberSec'],
        totalPlaytime: 60_000,
        numPeopleKilled: 3,
        entropy: 0,
        karma: -9,
    };
    return { getPlayer: () => all } as unknown as NS;
}

test('the game has exactly the tools in the catalog that it runs', () => {
    const ns = { atExit() {} } as unknown as NS;
    const onDemand = createOnDemand(ns);
    const scripts = createScripts(ns, onDemand);
    const queue = createQueue();
    const runner = createRunner(ns, queue, scripts);
    const file = new URL('../../tools.json', import.meta.url);
    const catalog = JSON.parse(readFileSync(file, 'utf8')) as {
        name: string;
        runs_in?: 'daemon' | 'both';
    }[];

    assert.deepEqual(
        Object.keys(gameTools(ns, queue, scripts, onDemand, runner)).sort(),
        catalog
            .filter((tool) => tool.runs_in === undefined)
            .map((tool) => tool.name)
            // No client ever sees these.
            .concat('ask_permission', 'install_augmentations', 'installed')
            .sort(),
    );
});

test('player leaves out spoilers, multipliers and playtime', () => {
    assert.deepEqual(player(nsWithIntelligence(0)), {
        money: 1000,
        hp: { current: 10, max: 10 },
        skills,
        hackingXp: 500,
        city: 'Sector-12',
        location: 'Travel Agency',
        jobs: {},
        factions: ['CyberSec'],
    });
});

test('player shows intelligence once it is unlocked', () => {
    assert.deepEqual(player(nsWithIntelligence(5)).skills, {
        ...skills,
        intelligence: 5,
    });
});
