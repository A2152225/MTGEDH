import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// AM-20: mass damage recipients with qualifiers, "each creature deals damage to itself", and prevention
// shields for recipient lists, colored sources, and combat-only amounts.
const gameId = 'test_am20_damage_selectors_trigger';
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
  state.damagePreventionEffects = []; // ensureGame can hand back the same state object between tests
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

function creature(id: string, controller: string, name: string, subtype: string, extra: any = {}) {
  const base = perm(id, controller, name, 'Creature — ' + subtype) as any;
  return { ...base, ...extra, card: { ...base.card, power: '2', toughness: '5', ...(extra.card || {}) }, basePower: 2, baseToughness: 5 };
}

function damageOn(game: any, id: string): number {
  const p = game.state.battlefield.find((x: any) => x.id === id);
  return Number(p?.damage ?? p?.markedDamage ?? p?.damageMarked ?? 0);
}

function shields(game: any): any[] {
  return Array.isArray(game.state.damagePreventionEffects) ? game.state.damagePreventionEffects : [];
}

const MODES = [
  { label: 'IR primary', primary: '1' },
  { label: 'legacy-first', primary: '0' },
] as const;

describe.each(MODES)('AM-20 damage selectors through executeTriggerEffect ($label)', ({ primary }) => {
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

  it('deals damage to each creature without flying and each planeswalker', () => {
    const game = setupGame([
      perm('src', p1, 'Source Quake', 'Enchantment'),
      creature('flyer', p2, 'Bird', 'Bird', { keywords: ['Flying'], card: { keywords: ['Flying'], oracle_text: 'Flying' } }),
      creature('ground', p2, 'Goblin', 'Goblin'),
      creature('mine', p1, 'Soldier', 'Soldier'),
      { ...perm('pw', p2, 'Jace', 'Legendary Planeswalker — Jace'), loyalty: 5, counters: { loyalty: 5 } },
    ]);
    executeTriggerEffect(game, p1, 'Source Quake',
      'Source Quake deals 3 damage to each creature without flying and each planeswalker.',
      { id: 'trigger-quake', source: 'src' });
    expect(damageOn(game, 'flyer')).toBe(0);
    expect(damageOn(game, 'ground')).toBe(3);
    expect(damageOn(game, 'mine')).toBe(3);
    const pw = game.state.battlefield.find((p: any) => p.id === 'pw');
    expect(Number(pw?.counters?.loyalty ?? pw?.loyalty)).toBe(2);
  });

  it('deals damage to each opponent and each creature your opponents control', () => {
    const game = setupGame([
      perm('src', p1, 'Source Wave', 'Enchantment'),
      creature('theirs', p2, 'Goblin', 'Goblin'),
      creature('mine', p1, 'Soldier', 'Soldier'),
    ]);
    executeTriggerEffect(game, p1, 'Source Wave',
      'Source Wave deals 2 damage to each opponent and each creature your opponents control.',
      { id: 'trigger-wave', source: 'src' });
    expect(lifeOf(game, p2)).toBe(38);
    expect(lifeOf(game, p1)).toBe(40);
    expect(damageOn(game, 'theirs')).toBe(2);
    expect(damageOn(game, 'mine')).toBe(0);
  });

  it('has each creature deal damage to itself equal to its power', () => {
    const game = setupGame([
      perm('src', p1, 'Source Mirror', 'Enchantment'),
      creature('a', p1, 'Soldier', 'Soldier'),
      creature('b', p2, 'Goblin', 'Goblin'),
    ]);
    executeTriggerEffect(game, p1, 'Source Mirror',
      'Each creature deals damage to itself equal to its power.',
      { id: 'trigger-mirror', source: 'src' });
    expect(damageOn(game, 'a')).toBe(2);
    expect(damageOn(game, 'b')).toBe(2);
  });

  it('shields each creature you control from the next 1 damage', () => {
    const game = setupGame([
      perm('src', p1, 'Source Censer', 'Enchantment'),
      creature('mine1', p1, 'Soldier', 'Soldier'),
      creature('mine2', p1, 'Cleric', 'Cleric'),
      creature('theirs', p2, 'Goblin', 'Goblin'),
    ]);
    executeTriggerEffect(game, p1, 'Source Censer',
      'Prevent the next 1 damage that would be dealt to each creature you control this turn.',
      { id: 'trigger-censer', source: 'src' });
    const ids = shields(game).map((e: any) => e.targetPermanentId).filter(Boolean).sort();
    expect(ids).toEqual(['mine1', 'mine2']);
    expect(shields(game).every((e: any) => e.remainingAmount === 1)).toBe(true);
  });

  it('prevents damage from black and/or red sources to creatures you control', () => {
    const game = setupGame([perm('src', p1, 'Source Salvation', 'Enchantment')]);
    executeTriggerEffect(game, p1, 'Source Salvation',
      'Prevent all damage that black and/or red sources would deal to creatures you control this turn.',
      { id: 'trigger-salvation', source: 'src' });
    const effect = shields(game).find((e: any) => Array.isArray(e.colors));
    expect(effect?.colors).toEqual(['B', 'R']);
    expect(effect?.recipientScope).toBe('your-creatures');
  });

  it('limits "the next 1 combat damage that would be dealt to you" to combat damage', () => {
    const game = setupGame([perm('src', p1, 'Source Griffin', 'Enchantment')]);
    executeTriggerEffect(game, p1, 'Source Griffin',
      'Prevent the next 1 combat damage that would be dealt to you this turn.',
      { id: 'trigger-griffin', source: 'src' });
    const effect = shields(game).find((e: any) => e.targetPlayerId === p1);
    expect(effect?.remainingAmount).toBe(1);
    expect(effect?.combatOnly).toBe(true);
  });

  it('deals per-target amounts to the targets in the order chosen', () => {
    const game = setupGame([
      perm('src', p1, 'Source Cone', 'Enchantment'),
      creature('a', p2, 'Goblin', 'Goblin'),
      creature('b', p2, 'Ogre', 'Ogre'),
      creature('c', p2, 'Giant', 'Giant'),
    ]);
    executeTriggerEffect(game, p1, 'Source Cone',
      'Source Cone deals 1 damage to any target, 2 damage to another target, and 3 damage to a third target.',
      { id: 'trigger-cone', source: 'src', targets: ['a', 'b', 'c'] } as any);
    expect([damageOn(game, 'a'), damageOn(game, 'b'), damageOn(game, 'c')]).toEqual([1, 2, 3]);
  });

  it('splits divided damage evenly among qualified chosen targets when no division was recorded', () => {
    const game = setupGame([
      perm('src', p1, 'Source Slide', 'Enchantment'),
      creature('att', p2, 'Goblin', 'Goblin', { attacking: p1 }),
      creature('blk', p1, 'Human', 'Human', { blocking: ['att'] }),
      creature('idle', p2, 'Ogre', 'Ogre'),
    ]);
    executeTriggerEffect(game, p1, 'Source Slide',
      'Source Slide deals 3 damage divided as you choose among any number of target attacking or blocking creatures without flying.',
      { id: 'trigger-slide', source: 'src', targets: ['att', 'blk', 'idle'] } as any);
    expect([damageOn(game, 'att'), damageOn(game, 'blk'), damageOn(game, 'idle')]).toEqual([2, 1, 0]);
  });
});
