import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { dealCombatDamage } from '../src/state/modules/turn.js';
import { flattenCombatDamageAttackerIds } from '../src/state/modules/turn-handlers/turnCombatDamageRecipientVariantTriggers.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// dealCombatDamage records player hits as defendingPlayerId -> Set of attacker ids. The recipient-variant
// pass ("Whenever this creature deals combat damage, ...") used to call .map on that object, threw
// "attackersThatDealtDamage.map is not a function", and skipped every any-recipient combat trigger.
// Live path: dealCombatDamage with an unblocked attacker hitting a player.

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

describe('combat damage recipient-variant triggers read the attacker map (live)', () => {
  beforeAll(async () => {
    await initDb();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('flattens arrays, Sets and defendingPlayerId -> Set maps', () => {
    expect(flattenCombatDamageAttackerIds(['a', 'b'])).toEqual(['a', 'b']);
    expect(flattenCombatDamageAttackerIds(new Set(['a']))).toEqual(['a']);
    expect(flattenCombatDamageAttackerIds({ p2: new Set(['a', 'b']), p3: ['c'] }).sort()).toEqual(['a', 'b', 'c']);
    expect(flattenCombatDamageAttackerIds(undefined)).toEqual([]);
  });

  it('queues "Whenever this creature deals combat damage" for a player hit without the .map error', async () => {
    const gameId = 'test_recipient_variant_attacker_map';
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId) as any;
    game.gameId = gameId;
    const state = game.state;
    state.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
    state.life = { p1: 40, p2: 40 };
    state.startingLife = 40;
    state.turnPlayer = 'p1';
    state.stack = [];
    state.battlefield = [{
      id: 'atk_1', controller: 'p1', owner: 'p1', attacking: 'p2', blockedBy: [], counters: {},
      card: { name: 'Test Raider', type_line: 'Creature — Human Warrior', power: '3', toughness: '3', oracle_text: 'Whenever this creature deals combat damage, you gain 2 life.' },
    }];
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');

    dealCombatDamage(game);

    const logged = [...warn.mock.calls, ...error.mock.calls].map((args) => args.map(String).join(' '));
    expect(logged.filter((line) => /recipient-variant|is not a function/.test(line))).toEqual([]);
    expect(Number(game.state.life.p2)).toBe(37);
    const triggers = (game.state.stack || []).filter((item: any) => item.type === 'triggered_ability' && item.source === 'atk_1');
    expect(triggers).toHaveLength(1);
    expect(String(triggers[0].effect)).toMatch(/gain 2 life/i);
    await resetGame(gameId);
  });
});
