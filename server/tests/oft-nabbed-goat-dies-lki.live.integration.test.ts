import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { destroyPermanent } from '../src/state/modules/counters_tokens.js';
import '../src/state/modules/priority.js';

/**
 * AM-19: "When this creature dies, if it had one or more -1/-1 counters on it, its owner draws that many cards and each
 * other player loses that much life" (Oft-Nabbed Goat) through the real destroy path in both IR modes: "that many" is
 * the dying creature's last-known -1/-1 counter count, the owner draws even when another player controlled it, and
 * "each other player" is everyone but the owner.
 */
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
const originalTrigger = process.env.ORACLE_IR_TRIGGER_PRIMARY;
const originalSpell = process.env.ORACLE_IR_SPELL_PRIMARY;
const GOAT_ORACLE = '{1}: Draw a card. Gain control of this creature and put a -1/-1 counter on it. Only your opponents may activate this ability and only as a sorcery.\nWhen this creature dies, if it had one or more -1/-1 counters on it, its owner draws that many cards and each other player loses that much life.';
const libraryFor = (pid: string) => [1, 2, 3, 4, 5].map((n) => ({ id: pid + '_l' + n, name: 'Card ' + n, type_line: 'Instant', mana_cost: '{1}', cmc: 1 }));
let seq = 0;
const created: string[] = [];

function setup(mode: '1' | '0', controller: string, counters: Record<string, number>) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  process.env.ORACLE_IR_SPELL_PRIMARY = mode;
  seq += 1;
  const gameId = 'am19_goat_' + mode + '_' + seq;
  created.push(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  games.set(gameId as any, game);
  const s = game.state as any;
  s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }, { id: 'p3', name: 'P3', life: 40 }];
  s.life = { p1: 40, p2: 40, p3: 40 };
  s.zones = Object.fromEntries(['p1', 'p2', 'p3'].map((pid) => [pid, { hand: [], graveyard: [], exile: [], library: libraryFor(pid), libraryCount: 5, handCount: 0, graveyardCount: 0 }]));
  s.stack = [];
  s.turnPlayer = 'p1';
  s.activePlayer = 'p1';
  s.phase = 'main1';
  s.battlefield = [{
    id: 'goat', controller, owner: 'p1', basePower: 3, baseToughness: 3, counters: { ...counters }, damageMarked: 0, tapped: false,
    card: { id: 'goat_card', name: 'Oft-Nabbed Goat', type_line: 'Creature \u2014 Goat', oracle_text: GOAT_ORACLE, power: '3', toughness: '3', mana_cost: '{2}{G}', cmc: 3, owner: 'p1' },
  }];
  return { game, s };
}

function resolveAll(game: any) {
  for (let i = 0; i < 4 && (game.state.stack || []).length > 0; i += 1) game.resolveTopOfStack();
}
const life = (s: any, pid: string) => Number(s.life?.[pid] ?? s.players.find((p: any) => p.id === pid)?.life);

describe('AM-19 Oft-Nabbed Goat dies trigger reads LKI counters (live destroy path, both IR modes)', () => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  afterEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = originalTrigger;
    process.env.ORACLE_IR_SPELL_PRIMARY = originalSpell;
    for (const id of created.splice(0)) { ResolutionQueueManager.removeQueue(id); games.delete(id as any); await deleteGame(id); }
  });

  for (const mode of ['1', '0'] as const) {
    it(`[mode ${mode}] owner-controlled with two -1/-1 counters: owner draws 2, every other player loses 2`, () => {
      const { game, s } = setup(mode, 'p1', { '-1/-1': 2 });
      expect(destroyPermanent(game, 'goat', true)).toBe(true);
      resolveAll(game);
      expect(s.zones.p1.hand.length, JSON.stringify(s.oracleAutomationGaps || [])).toBe(2);
      expect([life(s, 'p1'), life(s, 'p2'), life(s, 'p3')]).toEqual([40, 38, 38]);
      expect(s.oracleAutomationGaps || []).toEqual([]);
    });

    it(`[mode ${mode}] stolen with three -1/-1 counters: the owner still draws and the thief loses life`, () => {
      const { game, s } = setup(mode, 'p2', { '-1/-1': 3 });
      expect(destroyPermanent(game, 'goat', true)).toBe(true);
      resolveAll(game);
      expect(s.zones.p1.hand.length, JSON.stringify(s.oracleAutomationGaps || [])).toBe(3);
      expect(s.zones.p2.hand.length).toBe(0);
      expect([life(s, 'p1'), life(s, 'p2'), life(s, 'p3')]).toEqual([40, 37, 37]);
    });

    it(`[mode ${mode}] no -1/-1 counters: nothing happens`, () => {
      const { game, s } = setup(mode, 'p1', {});
      expect(destroyPermanent(game, 'goat', true)).toBe(true);
      resolveAll(game);
      expect(s.zones.p1.hand.length).toBe(0);
      expect([life(s, 'p1'), life(s, 'p2'), life(s, 'p3')]).toEqual([40, 40, 40]);
    });
  }
});
