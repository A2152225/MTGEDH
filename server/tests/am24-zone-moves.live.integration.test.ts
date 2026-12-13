import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { destroyPermanent } from '../src/state/modules/counters_tokens.js';
import '../src/state/modules/priority.js';

/**
 * AM-24: self zone moves on dies / put-into-graveyard triggers, through the live destroy path and the
 * server trigger stack, in both IR trigger modes (ORACLE_IR_TRIGGER_PRIMARY '1' and '0').
 * Covers "A if C. Otherwise, B." (Bogardan Phoenix), "third from the top" (Enigma Sphinx),
 * "his owner's library" (The Spot), a leading delayed clause (Brood of Cockroaches), a face-down pile
 * returned to the library (Triumph of Saint Katherine), "if it's a permanent card with mana value 3 or
 * less ... Otherwise" (Matter Reshaper) and a delayed token copy (Ochre Jelly).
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
  const gameId = 'am24_zone_' + mode + '_' + seq;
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



const PHOENIX = 'Flying\nWhen this creature dies, exile it if it had a death counter on it. Otherwise, return it to the battlefield under your control and put a death counter on it.';
const RESHAPER = "When this creature dies, reveal the top card of your library. You may put that card onto the battlefield if it's a permanent card with mana value 3 or less. Otherwise, put that card into your hand.";
const names = (cards: any[]) => (cards || []).map((card: any) => card.name);
const bfNames = (s: any) => (s.battlefield || []).map((perm: any) => perm.card?.name);

function dieAndResolve(game: any, s: any) {
  destroyPermanent(game, 'src', true);
  expect((s.stack || []).length).toBeGreaterThan(0);
  for (let i = 0; i < 4 && (s.stack || []).length; i++) game.resolveTopOfStack();
}

function advanceToEndStep(game: any, s: any) {
  s.phase = 'postcombatMain';
  s.step = 'MAIN2';
  game.nextStep();
  expect(String(s.step)).toBe('END');
  for (let i = 0; i < 4 && (s.stack || []).length; i++) game.resolveTopOfStack();
}

async function answerOption(gameId: string, wantPut: boolean) {
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const step = (queue?.steps || []).find((entry: any) => String(entry.type) === 'option_choice');
  expect(step).toBeDefined();
  const options: any[] = step.options || [];
  const pick = options.find((option: any) => {
    const text = String(option.id || '') + ' ' + String(option.label || '');
    return wantPut ? /\b(yes|put|accept|battlefield)\b/i.test(text) : /\b(no|decline|don't|skip)\b/i.test(text);
  });
  expect(pick, JSON.stringify(options)).toBeDefined();
  const handlers: Record<string, Function> = {};
  const socket = { data: { playerId: 'p1', spectator: false }, rooms: new Set([gameId]), on: (event: string, handler: Function) => { handlers[event] = handler; }, emit: () => {} } as any;
  registerResolutionHandlers(io, socket);
  await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections: [String(pick.id)], cancelled: false });
}

describe('AM-24 self zone moves on dies triggers (live)', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  afterEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = originalPrimary;
    for (const id of created.splice(0)) {
      ResolutionQueueManager.removeQueue(id);
      games.delete(id as any);
      await deleteGame(id);
    }
  });

  for (const mode of ['1', '0'] as const) {
    describe('ORACLE_IR_TRIGGER_PRIMARY=' + mode, () => {
      it('Bogardan Phoenix without a death counter returns with one', () => {
        const { game, s } = setup(mode, { name: 'Bogardan Phoenix', typeLine: 'Creature — Phoenix', oracle: PHOENIX, power: 3, toughness: 3, manaCost: '{2}{R}{R}{R}', cmc: 5 });
        dieAndResolve(game, s);
        const phoenix = s.battlefield.find((perm: any) => perm.card?.name === 'Bogardan Phoenix');
        expect(phoenix).toBeDefined();
        expect(phoenix.controller).toBe('p1');
        expect(Number(phoenix.counters?.death || 0)).toBe(1);
        expect(names(s.zones.p1.graveyard)).not.toContain('Bogardan Phoenix');
        expect(bfNames(s)).toContain('Opp Bear');
      });

      it('Bogardan Phoenix with a death counter is exiled from the graveyard', () => {
        const { game, s } = setup(mode, { name: 'Bogardan Phoenix', typeLine: 'Creature — Phoenix', oracle: PHOENIX, power: 3, toughness: 3, manaCost: '{2}{R}{R}{R}', cmc: 5, counters: { death: 1 } });
        dieAndResolve(game, s);
        expect(names(s.zones.p1.exile)).toEqual(['Bogardan Phoenix']);
        expect(names(s.zones.p1.graveyard)).not.toContain('Bogardan Phoenix');
        expect(bfNames(s)).toEqual(['Opp Bear']);
      });

      it('Enigma Sphinx goes into the library third from the top', () => {
        const { game, s } = setup(mode, { name: 'Enigma Sphinx', typeLine: 'Artifact Creature — Sphinx', oracle: 'Flying\nWhen this creature is put into your graveyard from the battlefield, put it into your library third from the top.', power: 5, toughness: 4, manaCost: '{4}{W}{U}{B}', cmc: 7 });
        dieAndResolve(game, s);
        expect(names(s.zones.p1.library)).toEqual(['Forest', 'Grizzly Bears', 'Enigma Sphinx', 'Shock', 'Hill Giant', 'Island']);
        expect(names(s.zones.p1.graveyard)).toEqual([]);
      });

      it("The Spot goes on the bottom of his owner's library", () => {
        const { game, s } = setup(mode, { name: 'The Spot, Living Portal', typeLine: 'Legendary Creature — Human Scientist Villain', oracle: "When ~ enters, exile up to one target nonland permanent and up to one target nonland permanent card from a graveyard.\nWhen ~ dies, put him on the bottom of his owner's library. If you do, return the exiled cards to their owners' hands.", power: 4, toughness: 4, manaCost: '{3}{W}{B}', cmc: 5 });
        dieAndResolve(game, s);
        expect(names(s.zones.p1.library).slice(-1)).toEqual(['The Spot, Living Portal']);
        expect(names(s.zones.p1.graveyard)).toEqual([]);
        expect(bfNames(s)).toEqual(['Opp Bear']);
      });

      it('Brood of Cockroaches waits for the next end step, then costs 1 life and returns to hand', () => {
        const { game, s } = setup(mode, { name: 'Brood of Cockroaches', typeLine: 'Creature — Insect', oracle: 'When this creature is put into your graveyard from the battlefield, at the beginning of the next end step, you lose 1 life and return this card to your hand.', power: 1, toughness: 1, manaCost: '{1}{B}', cmc: 2 });
        dieAndResolve(game, s);
        expect(s.life.p1).toBe(40);
        expect(names(s.zones.p1.graveyard)).toEqual(['Brood of Cockroaches']);
        expect((s.delayedTriggerRegistry?.triggers || []).length).toBe(1);
        advanceToEndStep(game, s);
        expect(s.life.p1).toBe(39);
        expect(names(s.zones.p1.hand)).toEqual(['Brood of Cockroaches']);
        expect(names(s.zones.p1.graveyard)).toEqual([]);
      });

      it('Triumph of Saint Katherine shuffles itself and the top six cards back on top, face up', () => {
        const { game, s } = setup(mode, { name: 'Triumph of Saint Katherine', typeLine: 'Creature — Human Warrior', oracle: 'Praesidium Protectiva — When this creature is put into your graveyard from the battlefield, exile it and the top six cards of your library in a face-down pile. If you do, shuffle that pile and put it back on top of your library.', power: 4, toughness: 3, manaCost: '{3}{W}', cmc: 4 });
        dieAndResolve(game, s);
        const library = s.zones.p1.library || [];
        expect(library).toHaveLength(6);
        expect([...names(library)].sort()).toEqual(['Forest', 'Grizzly Bears', 'Hill Giant', 'Island', 'Shock', 'Triumph of Saint Katherine']);
        expect(library.some((card: any) => card.faceDown)).toBe(false);
        expect(names(s.zones.p1.exile)).toEqual([]);
        expect(names(s.zones.p1.graveyard)).toEqual([]);
      });

      it('Matter Reshaper puts a revealed permanent card with mana value 3 or less onto the battlefield when accepted', async () => {
        const { game, s, gameId } = setup(mode, { name: 'Matter Reshaper', typeLine: 'Creature — Eldrazi', oracle: RESHAPER, power: 3, toughness: 2, manaCost: '{2}{C}', cmc: 3 });
        dieAndResolve(game, s);
        await answerOption(gameId, true);
        const after = game.state as any; // the resolution path replaces the state object
        expect(bfNames(after)).toContain('Forest');
        expect(names(after.zones.p1.hand)).toEqual([]);
        expect(names(after.zones.p1.library)[0]).toBe('Grizzly Bears');
      });

      it('Matter Reshaper puts the revealed card into hand when declined', async () => {
        const { game, s, gameId } = setup(mode, { name: 'Matter Reshaper', typeLine: 'Creature — Eldrazi', oracle: RESHAPER, power: 3, toughness: 2, manaCost: '{2}{C}', cmc: 3 });
        dieAndResolve(game, s);
        await answerOption(gameId, false);
        const after = game.state as any; // the resolution path replaces the state object
        expect(bfNames(after)).not.toContain('Forest');
        expect(names(after.zones.p1.hand)).toEqual(['Forest']);
        expect(names(after.zones.p1.library)[0]).toBe('Grizzly Bears');
      });

      it('Ochre Jelly creates one token copy at the next end step with half the +1/+1 counters', () => {
        const { game, s } = setup(mode, { name: 'Ochre Jelly', typeLine: 'Creature — Ooze', oracle: "Trample\nSplit — When this creature dies, if it had two or more +1/+1 counters on it, create a token that's a copy of it at the beginning of the next end step. The token enters with half that many +1/+1 counters on it, rounded down.", power: 0, toughness: 0, manaCost: '{X}{G}', cmc: 1, counters: { '+1/+1': 4 } });
        dieAndResolve(game, s);
        expect(bfNames(s)).toEqual(['Opp Bear']);
        const registered = (s.delayedTriggerRegistry?.triggers || []).map((entry: any) => String(entry.effect || ''));
        expect(registered.some((effect: string) => /create a token that's a copy of it/i.test(effect))).toBe(true);
        advanceToEndStep(game, s);
        expect((s.delayedTriggerRegistry?.triggers || []).length).toBe(0);
        // AM-27: "The token enters with half that many +1/+1 counters on it, rounded down" (4 -> 2), so the
        // 0/0 copy survives state-based actions; exactly one token, never a duplicate immediate one.
        const after = game.state as any;
        const jellies = (after.battlefield || []).filter((perm: any) => perm.card?.name === 'Ochre Jelly');
        expect(jellies).toHaveLength(1);
        expect(Boolean(jellies[0].isToken || jellies[0].card?.isToken)).toBe(true);
        expect(jellies[0].controller).toBe('p1');
        expect(Number(jellies[0].counters?.['+1/+1'] || 0)).toBe(2);
        expect(names(after.zones.p1.graveyard)).toEqual(['Ochre Jelly']);
      });
    });
  }
});

