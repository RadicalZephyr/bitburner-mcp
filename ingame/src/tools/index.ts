import type { NS } from '@ns';
import type { Tool } from '../connection.ts';
import { player } from './player.ts';

/**
 * Every tool the game can run. The names have to match `tools.json`.
 *
 * @param ns - Netscript API
 * @returns The tools by name
 */
export function gameTools(ns: NS): Record<string, Tool> {
    return {
        player: () => player(ns),
    };
}
