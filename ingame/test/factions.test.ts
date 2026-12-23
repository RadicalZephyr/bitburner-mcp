import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOnDemand } from '../src/on_demand.ts';
import { createQueue } from '../src/queue.ts';
import { createRunner } from '../src/runner.ts';
import { createScripts } from '../src/scripts.ts';
import { createFactions } from '../src/tools/factions.ts';
import { fakeGame } from './fake_game.ts';

function start() {
    const game = fakeGame();
    const { ns, late } = game;
    late.installed = ['BitWire', 'NeuroFlux Governor'];
    late.waiting = ['Neurotrainer I', 'NeuroFlux Governor'];
    late.waiting.push('NeuroFlux Governor');
    late.factions = {
        CyberSec: {
            reputation: 1234.5,
            favor: 20.04,
            sells: ['BitWire', 'BitWire II', 'NeuroFlux Governor'],
        },
        NiteSec: {
            reputation: 0,
            sells: ['Neurotrainer I', 'NeuroFlux Governor', 'Core'],
        },
    };
    const queue = createQueue();
    const scripts = createScripts(ns, createOnDemand(ns));
    const runner = createRunner(ns, queue, scripts, 2000);
    const tool = createFactions(ns, queue, runner);
    return { game, factions: async (args = {}) => tool(args) };
}

test('says how the player stands with the factions they joined', async () => {
    const { factions } = start();

    assert.deepEqual(await factions(), {
        factions: [
            {
                name: 'CyberSec',
                reputation: 1235,
                favor: 20,
                favorAfterInstall: 30.6,
            },
            {
                name: 'NiteSec',
                reputation: 0,
                favor: 0,
                favorAfterInstall: 10.6,
            },
        ],
        work: { type: 'CRIME' },
        waitingToBeInstalled: { 'Neurotrainer I': 1, 'NeuroFlux Governor': 2 },
    });
});

test('only looks at the factions it is asked for', async () => {
    const { factions } = start();

    const result = (await factions({ names: ['NiteSec'] })) as {
        factions: { name: string }[];
    };

    assert.deepEqual(
        result.factions.map(({ name }) => name),
        ['NiteSec'],
    );
});

test('lists what they sell that the player does not have', async () => {
    const { factions } = start();

    const { augmentations } = (await factions({ augmentations: true })) as {
        augmentations: { name: string }[];
    };

    const effects = { hacking: 1.05 };
    assert.deepEqual(augmentations, [
        {
            name: 'NeuroFlux Governor',
            factions: ['CyberSec', 'NiteSec'],
            price: 1800,
            reputation: 500,
            effects,
        },
        // BitWire is installed, so nothing is missing.
        {
            name: 'BitWire II',
            factions: ['CyberSec'],
            price: 1000,
            reputation: 500,
            effects,
        },
        {
            name: 'Core',
            factions: ['NiteSec'],
            price: 400,
            reputation: 500,
            effects,
        },
    ]);
});

test('names the prerequisites that are missing', async () => {
    const { game, factions } = start();
    game.late.installed = [];

    const { augmentations } = (await factions({ augmentations: true })) as {
        augmentations: { name: string; needsFirst?: string[] }[];
    };

    const second = augmentations.find(({ name }) => name === 'BitWire II');
    assert.deepEqual(second?.needsFirst, ['BitWire']);
});

test('says what helps when the game does not allow it', async () => {
    const { game, factions } = start();
    game.late.access = false;

    await assert.rejects(
        factions(),
        /only lets scripts see this in BitNode 4.*`screen`/s,
    );
});

test('says what helps when there is too little RAM', async () => {
    const { game, factions } = start();
    await factions();
    game.free.gb = 1;

    await assert.rejects(factions(), /GB.*16 times less.*`screen`/s);
});
