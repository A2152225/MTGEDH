import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { destroyPermanent } from '../src/state/modules/counters_tokens.js';
import { sacrificePermanent } from '../src/state/modules/upkeep-triggers.js';
import '../src/state/modules/priority.js';

/**
 * AM-23: dies / leaves-the-battlefield triggers keep last-known information (CR 603.10a, 608.2h)
 * through the real destroy, sacrifice and state-based-action paths, in both IR trigger modes.
 */
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
const originalPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;
const libraryFor = (pid: string) => [
  { id: pid + '_l1', name: 'Forest', type_line: 'Basic Land — Forest', mana_cost: '', cmc: 0 },
  { id: pid + '_c2', name: 'Grizzly Bears', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2, power: '2', toughness: '2' },
  { id: pid + '_i3', name: 'Shock', type_line: 'Instant', mana_cost: '{R}', cmc: 1 },
  { id: pid + '_c4', name: 'Hill Giant', type_line: 'Creature — Giant', mana_cost: '{3}{R}', cmc: 4, power: '3', toughness: '3' },
  { id: pid + '_l5', name: 'Island', type_line: 'Basic Land — Island', mana_cost: '', cmc: 0 },
];
let seq = 0;
const created: string[] = [];

function setup(mode: '1' | '0', source: { name: string; typeLine: string; oracle: string; power: number; toughness: number; manaCost: string; cmc: number; counters?: Record<string, number> }) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  seq += 1;
  const gameId = 'am23_dies_lki_' + mode + '_' + seq;
  created.push(gameId);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  games.set(gameId as any, game);
  const s = game.state as any;
  s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
  s.life = { p1: 40, p2: 40 };
  s.zones = {
    p1: { hand: [], graveyard: [], exile: [], library: libraryFor('p1'), libraryCount: 5, handCount: 0, graveyardCount: 0 },
    p2: { hand: [], graveyard: [], exile: [], library: libraryFor('p2'), libraryCount: 5, handCount: 0, graveyardCount: 0 },
  };
  s.stack = [];
  s.turnPlayer = 'p1';
  s.activePlayer = 'p1';
  s.phase = 'main1';
  s.battlefield = [
    {
      id: 'src', controller: 'p1', owner: 'p1', basePower: source.power, baseToughness: source.toughness,
      counters: { ...(source.counters || {}) }, damageMarked: 0, tapped: false,
      card: { id: 'src_card', name: source.name, type_line: source.typeLine, oracle_text: source.oracle, power: String(source.power), toughness: String(source.toughness), mana_cost: source.manaCost, cmc: source.cmc },
    },
    { id: 'opp', controller: 'p2', owner: 'p2', basePower: 2, baseToughness: 2, counters: {}, damageMarked: 0, card: { id: 'opp_card', name: 'Opp Bear', type_line: 'Creature — Bear', power: '2', toughness: '2', mana_cost: '{1}{G}', cmc: 2 } },
  ];
  return { game, s, gameId };
}

function resolveAll(game: any) {
  for (let i = 0; i < 4 && (game.state.stack || []).length > 0; i += 1) game.resolveTopOfStack();
}
const tokens = (s: any) => (s.battlefield || []).filter((p: any) => p.isToken || p.card?.isToken || /^token/.test(String(p.id)));
const stackEffects = (s: any) => (s.stack || []).map((x: any) => String(x.effect || x.description || '').toLowerCase());

const TALAS = { name: 'Talas Lookout', typeLine: 'Creature — Human Pirate', oracle: 'Flying\nWhen this creature dies, look at the top two cards of your library. Put one of them into your hand and the other into your graveyard.', power: 3, toughness: 2, manaCost: '{3}{U}', cmc: 4 };
const MYCOID = { name: 'Mycoid Shepherd', typeLine: 'Creature — Fungus', oracle: 'Whenever this creature or another creature you control with power 5 or greater dies, you may gain 5 life.', power: 5, toughness: 4, manaCost: '{1}{G}{G}{W}', cmc: 4 };
const CALDAIA = { name: 'Caldaia Guardian', typeLine: 'Creature — Human Soldier', oracle: 'Whenever this creature or another creature you control with mana value 4 or greater dies, create two 1/1 green and white Citizen creature tokens.', power: 2, toughness: 4, manaCost: '{3}{G}{W}', cmc: 5 };
const WARBEAST = { name: 'Warbeast of Gorgoroth', typeLine: 'Creature — Beast', oracle: 'Trample\nWhenever this creature or another creature you control with power 4 or greater dies, amass Orcs 2.', power: 5, toughness: 5, manaCost: '{3}{R}{R}', cmc: 5 };
const ZODIAC = { name: 'Zodiac Dragon', typeLine: 'Creature — Dragon', oracle: 'Flying\nWhen this creature is put into your graveyard from the battlefield, you may return it to your hand.', power: 8, toughness: 8, manaCost: '{7}{R}{R}', cmc: 9 };
const DEATHKNELL = { name: 'Deathknell Berserker', typeLine: 'Creature — Elf Berserker', oracle: 'When this creature dies, if its power was 3 or greater, create a 2/2 black Zombie Berserker creature token.', power: 2, toughness: 2, manaCost: '{1}{B}', cmc: 2 };
const CHRONOZOA = { name: 'Chronozoa', typeLine: 'Creature — Illusion', oracle: 'Flying\nWhen this creature dies, if it had no time counters on it, create two tokens that are copies of it.', power: 3, toughness: 3, manaCost: '{3}{U}', cmc: 4 };
const ENDURING = { name: 'Enduring Curiosity', typeLine: 'Enchantment Creature — Cat Glimmer', oracle: "Flash\nWhenever a creature you control deals combat damage to a player, draw a card.\nWhen Enduring Curiosity dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment. (It's not a creature.)", power: 4, toughness: 3, manaCost: '{2}{U}{U}', cmc: 4 };
const VESSEL = { name: 'Infernal Vessel', typeLine: 'Creature — Human Cleric', oracle: "When this creature dies, if it wasn't a Demon, return it to the battlefield under its owner's control with two +1/+1 counters on it. It's a Demon in addition to its other types.", power: 2, toughness: 1, manaCost: '{2}{B}', cmc: 3 };
const FANG = { name: "Fang, Roku's Companion", typeLine: 'Legendary Creature — Dragon', oracle: "Flying\nWhen Fang dies, if he wasn't a Spirit, return this card to the battlefield under your control. He's a Spirit in addition to his other types.", power: 4, toughness: 4, manaCost: '{3}{R}{R}', cmc: 5 };
const PSYCHOMANCER = { name: 'Psychomancer', typeLine: 'Artifact Creature — Necron Wizard', oracle: 'Harbinger of Despair — Whenever this creature or another nontoken artifact you control is put into a graveyard from the battlefield or is put into exile from the battlefield, target opponent loses 1 life and you gain 1 life.', power: 3, toughness: 4, manaCost: '{2}{B}', cmc: 3 };

describe('AM-23 dies-trigger last-known information (live paths, both IR modes)', () => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });
  afterEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = originalPrimary;
    for (const id of created.splice(0)) { ResolutionQueueManager.removeQueue(id); games.delete(id as any); await deleteGame(id); }
  });

  for (const mode of ['1', '0'] as const) {
    it(`[mode ${mode}] destroy: multi-sentence self-dies effect resolves in full (Talas Lookout)`, () => {
      const { game, s } = setup(mode, TALAS);
      expect(destroyPermanent(game, 'src', true)).toBe(true);
      expect(stackEffects(s).some((e) => e.includes('put one of them into your hand'))).toBe(true);
      resolveAll(game);
      expect(s.zones.p1.hand.length).toBe(1);
      expect(s.zones.p1.library.length).toBe(3);
      expect(s.zones.p1.graveyard.length).toBe(2);
    });

    it(`[mode ${mode}] sacrifice: "this creature or another creature with power N" fires for itself (Mycoid Shepherd)`, () => {
      const { game, s } = setup(mode, MYCOID);
      sacrificePermanent(game, 'src', 'p1');
      expect(stackEffects(s)).toContain('you may gain 5 life');
    });

    it(`[mode ${mode}] destroy: "this creature or another creature with mana value N" fires for itself (Caldaia Guardian)`, () => {
      const { game, s } = setup(mode, CALDAIA);
      destroyPermanent(game, 'src', true);
      resolveAll(game);
      expect(tokens(s).filter((p: any) => /citizen/i.test(String(p.card?.type_line || p.card?.name || ''))).length).toBe(2);
    });

    it(`[mode ${mode}] SBA: lethal damage fires "this creature or another ... power N" for itself (Warbeast of Gorgoroth)`, () => {
      const { game, s } = setup(mode, WARBEAST);
      s.battlefield[0].damageMarked = 5;
      game.runSBA();
      expect(s.battlefield.some((p: any) => p.id === 'src')).toBe(false);
      resolveAll(game);
      const army = tokens(s).find((p: any) => /army/i.test(String(p.card?.type_line || p.card?.name || '')));
      expect(army?.counters?.['+1/+1']).toBe(2);
    });

    it(`[mode ${mode}] SBA: "is put into your graveyard from the battlefield" self trigger fires (Zodiac Dragon)`, () => {
      const { game, s } = setup(mode, ZODIAC);
      s.battlefield[0].damageMarked = 8;
      game.runSBA();
      expect(s.zones.p1.graveyard.length).toBe(1);
      expect(stackEffects(s)).toContain('you may return it to your hand');
    });

    it(`[mode ${mode}] destroy: "if its power was 3 or greater" reads LKI power incl. counters (Deathknell Berserker)`, () => {
      const boosted = setup(mode, { ...DEATHKNELL, counters: { '+1/+1': 1 } });
      destroyPermanent(boosted.game, 'src', true);
      resolveAll(boosted.game);
      expect(tokens(boosted.s).filter((p: any) => /zombie/i.test(String(p.card?.type_line || p.card?.name || ''))).length).toBe(1);

      const plain = setup(mode, DEATHKNELL);
      destroyPermanent(plain.game, 'src', true);
      resolveAll(plain.game);
      expect(tokens(plain.s).length).toBe(0);
    });

    it(`[mode ${mode}] destroy: "create two tokens that are copies of it" copies the LKI source; time counter blocks it (Chronozoa)`, () => {
      const fresh = setup(mode, CHRONOZOA);
      destroyPermanent(fresh.game, 'src', true);
      resolveAll(fresh.game);
      const copies = tokens(fresh.s).filter((p: any) => String(p.card?.name || '') === 'Chronozoa');
      expect(copies.length).toBe(2);

      const aged = setup(mode, { ...CHRONOZOA, counters: { time: 1 } });
      destroyPermanent(aged.game, 'src', true);
      resolveAll(aged.game);
      expect(tokens(aged.s).length).toBe(0);
    });

    it(`[mode ${mode}] destroy: "It's an enchantment" / "It's a Demon" riders stay with the return (Enduring Curiosity, Infernal Vessel)`, () => {
      const enduring = setup(mode, ENDURING);
      destroyPermanent(enduring.game, 'src', true);
      resolveAll(enduring.game);
      const back = enduring.s.battlefield.find((p: any) => p.card?.name === 'Enduring Curiosity');
      expect(back).toBeTruthy();
      expect(enduring.s.oracleAutomationGaps || []).toEqual([]);

      const vessel = setup(mode, VESSEL);
      destroyPermanent(vessel.game, 'src', true);
      resolveAll(vessel.game);
      const returned = vessel.s.battlefield.find((p: any) => p.card?.name === 'Infernal Vessel');
      expect(returned?.counters?.['+1/+1']).toBe(2);
      expect(vessel.s.oracleAutomationGaps || []).toEqual([]);

      const fang = setup(mode, FANG);
      destroyPermanent(fang.game, 'src', true);
      resolveAll(fang.game);
      expect(fang.s.battlefield.some((p: any) => p.card?.name === "Fang, Roku's Companion")).toBe(true);
      expect(fang.s.oracleAutomationGaps || []).toEqual([]);
    });

    it(`[mode ${mode}] sacrifice: artifact creature "this creature or another nontoken artifact" self trigger (Psychomancer)`, () => {
      const { game, s } = setup(mode, PSYCHOMANCER);
      sacrificePermanent(game, 'src', 'p1');
      expect(stackEffects(s)).toContain('target opponent loses 1 life and you gain 1 life');
    });
  }
});
