import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// AM-17: effect amounts the IR used to leave unresolved (where-X selector counts,
// compound "loses N life, draws..., and creates ..." lists, "that much" after a zone step).
const gameId = 'test_am17_quantity_resolution_trigger';
const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;

function noopIo() {
  return { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
}

async function resetGame() {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  try { await deleteGame(gameId); } catch { /* test-only cleanup */ }
}

function libraryCards(owner: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: owner + '_lib_' + i, name: 'Card ' + i, type_line: 'Instant', owner }));
}

function setupGame(battlefield: any[]) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
  const game = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  games.set(gameId as any, game as any);
  (game as any).gameId = gameId;
  const state = game.state as any;
  state.players = [
    { id: p1, name: 'P1', spectator: false, life: 40 },
    { id: p2, name: 'P2', spectator: false, life: 40 },
  ];
  state.turnOrder = [p1, p2];
  state.startingLife = 40;
  state.life = { [p1]: 40, [p2]: 40 };
  state.battlefield = battlefield;
  const libs: Record<string, any[]> = { [p1]: libraryCards(p1, 6), [p2]: libraryCards(p2, 6) };
  state.zones = Object.fromEntries([p1, p2].map(pid => [pid, {
    hand: [], handCount: 0, graveyard: [], graveyardCount: 0,
    library: libs[pid].map(card => ({ ...card })), libraryCount: libs[pid].length,
  }]));
  (game as any).libraries = new Map([[p1, libs[p1].map(card => ({ ...card }))], [p2, libs[p2].map(card => ({ ...card }))]]);
  return game as any;
}

function perm(id: string, controller: string, name: string, typeLine: string) {
  return { id, controller, owner: controller, tapped: false, counters: {}, card: { id: id + '_card', name, type_line: typeLine } };
}

function lifeOf(game: any, pid: string): number {
  return Number(game.state.life?.[pid] ?? game.state.players.find((p: any) => p.id === pid)?.life);
}

const MODES = [
  { label: 'IR primary', primary: '1' },
  { label: 'legacy-first', primary: '0' },
] as const;

describe.each(MODES)('AM-17 quantity resolution through executeTriggerEffect ($label)', ({ primary }) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(noopIo());
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await resetGame();
  });

  afterEach(async () => {
    delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    await resetGame();
  });

  it('counts a land subtype for "where X is the number of Swamps you control"', () => {
    const game = setupGame([
      perm('src', p1, 'Source Witch', 'Creature — Human Warlock'),
      perm('swamp_1', p1, 'Swamp', 'Basic Land — Swamp'),
      perm('swamp_2', p1, 'Swamp', 'Basic Land — Swamp'),
      perm('forest_1', p1, 'Forest', 'Basic Land — Forest'),
      perm('swamp_opp', p2, 'Swamp', 'Basic Land — Swamp'),
    ]);
    executeTriggerEffect(game, p1, 'Source Witch',
      'Each opponent loses X life, where X is the number of Swamps you control.',
      { id: 'trigger-swamps', source: 'src' });
    expect(lifeOf(game, p2)).toBe(38);
    expect(lifeOf(game, p1)).toBe(40);
  });

  it('counts creature subtypes and ignores other controllers for a token amount', () => {
    const game = setupGame([
      perm('src', p1, 'Source Captain', 'Creature — Human Soldier'),
      perm('human_1', p1, 'Villager', 'Creature — Human Peasant'),
      perm('elf_1', p1, 'Elf', 'Creature — Elf'),
      perm('human_opp', p2, 'Villager', 'Creature — Human Peasant'),
    ]);
    executeTriggerEffect(game, p1, 'Source Captain',
      'Create X 1/1 white Human creature tokens, where X is the number of Humans you control.',
      { id: 'trigger-humans', source: 'src' });
    const tokens = game.state.battlefield.filter((p: any) => p.isToken && p.controller === p1);
    expect(tokens).toHaveLength(2);
  });

  it('splits "you draw three cards, gain 6 life, and create three Bat tokens" into every action', () => {
    const game = setupGame([perm('src', p1, 'Source Gambit', 'Enchantment')]);
    executeTriggerEffect(game, p1, 'Source Gambit',
      'You draw three cards, gain 6 life, and create three 2/1 black Bat creature tokens with flying.',
      { id: 'trigger-gambit', source: 'src' });
    expect(lifeOf(game, p1)).toBe(46);
    expect(game.state.zones[p1].hand).toHaveLength(3);
    const bats = game.state.battlefield.filter((p: any) => p.isToken && /Bat/i.test(String(p.card?.name ?? '') + String(p.card?.type_line ?? '')));
    expect(bats).toHaveLength(3);
  });

  it('counts "for each artifact sacrificed this way" after each opponent sacrifices', () => {
    const game = setupGame([
      perm('src', p1, 'Source Ruin', 'Enchantment'),
      perm('art_opp', p2, 'Memnite', 'Artifact Creature — Construct'),
      perm('art_mine', p1, 'Sol Ring', 'Artifact'),
    ]);
    executeTriggerEffect(game, p1, 'Source Ruin',
      'Each opponent sacrifices an artifact. For each artifact sacrificed this way, you create a Treasure token.',
      { id: 'trigger-ruin', source: 'src' });
    expect(game.state.battlefield.some((p: any) => p.id === 'art_opp')).toBe(false);
    expect(game.state.battlefield.some((p: any) => p.id === 'art_mine')).toBe(true);
    const treasures = game.state.battlefield.filter((p: any) => p.isToken && p.controller === p1 && /Treasure/i.test(String(p.card?.name ?? '')));
    expect(treasures).toHaveLength(1);
  });

  it('binds "that much life" to the permanents the previous step destroyed', () => {
    const game = setupGame([
      perm('src', p1, 'Source Scrapper', 'Creature — Human Artificer'),
      perm('art_1', p1, 'Mind Stone', 'Artifact'),
      perm('art_2', p1, 'Sol Ring', 'Artifact'),
      perm('art_opp', p2, 'Arcane Signet', 'Artifact'),
    ]);
    executeTriggerEffect(game, p1, 'Source Scrapper',
      'Destroy all artifacts you control. You gain that much life.',
      { id: 'trigger-that-much', source: 'src' });
    expect(game.state.battlefield.map((p: any) => p.id).sort()).toEqual(['art_opp', 'src']);
    expect(lifeOf(game, p1)).toBe(42);
  });
});
