import { beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { maybeApplyOracleIrChoiceStepFromResolution } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerMaybeApplyChoiceStep.js';
import '../src/state/modules/priority.js';

// "When this creature dies, learn." (Eyetwitch, Dream Strix): learn is a choice (CR 701.48a: reveal a Lesson from
// outside the game, discard a card to draw a card, or do nothing). A trigger that never accepted an optional
// decision used to resolve learn as a silent no-op; it must ask the controller, with a "do nothing" option.
const io = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } } as any;
const DECLINE = 'learn:decline';
let seq = 0;

function dieWithLearn(mode: string, handSize: number) {
  process.env.ORACLE_IR_TRIGGER_PRIMARY = mode;
  const gameId = 'am29_learn_' + mode + '_' + (seq++);
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId) as any;
  games.set(gameId as any, game);
  const s = game.state as any;
  const lib = (pid: string) => [1, 2, 3, 4, 5].map((i) => ({ id: pid + '_l' + i, name: 'Card' + i, type_line: 'Creature — Bear', oracle_text: '', mana_cost: '{1}', cmc: 1, power: '2', toughness: '2' }));
  const hand = [
    { id: 'h1', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.' },
    { id: 'h2', name: 'Opt', type_line: 'Instant', oracle_text: 'Scry 1. Draw a card.' },
  ].slice(0, handSize);
  s.players = [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }];
  s.zones = {
    p1: { hand, graveyard: [], exile: [], library: lib('p1'), libraryCount: 5, handCount: hand.length, graveyardCount: 0 },
    p2: { hand: [], graveyard: [], exile: [], library: lib('p2'), libraryCount: 5, handCount: 0, graveyardCount: 0 },
  };
  s.turnPlayer = 'p1'; s.activePlayer = 'p1'; s.phase = 'main1'; s.priority = 'p1';
  s.battlefield = [
    { id: 'src', controller: 'p1', owner: 'p1', counters: {}, basePower: 1, baseToughness: 1, card: { id: 'src_c', name: 'Eyetwitch', type_line: 'Creature — Eye Bat', oracle_text: 'Flying\nWhen this creature dies, learn.', power: '1', toughness: '1' } },
  ];
  game.movePermanentToGraveyard('src', true);
  expect(s.stack.length).toBe(1);
  game.resolveTopOfStack();
  const learnSteps = () => ResolutionQueueManager.getQueue(gameId).steps.filter((st: any) => /learn/i.test(String(st.description || '')));
  return { game, s, gameId, learnSteps };
}

function answer(game: any, gameId: string, step: any, selection: string) {
  const ctx = (game.ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;
  ResolutionQueueManager.completeStep?.(gameId, step.id, { selections: [selection] } as any);
  return maybeApplyOracleIrChoiceStepFromResolution(ctx, step, { selections: [selection] });
}

describe('learn from a dies trigger asks the controller (both IR modes)', () => {
  beforeAll(async () => { await initDb(); initializePriorityResolutionHandler(io); });

  for (const mode of ['1', '0']) {
    it('offers each hand card plus do nothing; discarding draws a card (mode ' + mode + ')', () => {
      const { game, s, gameId, learnSteps } = dieWithLearn(mode, 2);
      const steps = learnSteps();
      expect(steps.length).toBe(1);
      const ids = (steps[0].options || []).map((o: any) => String(o.id));
      expect(ids).toEqual(expect.arrayContaining(['h1', 'h2', DECLINE]));
      expect(answer(game, gameId, steps[0], 'h1')).toBeTruthy();
      const hand = s.zones.p1.hand.map((c: any) => c.id);
      expect(hand).not.toContain('h1');
      expect(hand.length).toBe(2);
      expect(s.zones.p1.graveyard.map((c: any) => c.id)).toContain('h1');
    });

    it('do nothing leaves hand and graveyard alone without re-prompting (mode ' + mode + ')', () => {
      const { game, s, gameId, learnSteps } = dieWithLearn(mode, 2);
      const steps = learnSteps();
      expect(steps.length).toBe(1);
      answer(game, gameId, steps[0], DECLINE);
      expect(s.zones.p1.hand.map((c: any) => c.id).sort()).toEqual(['h1', 'h2']);
      expect(s.zones.p1.graveyard.filter((c: any) => c.id !== 'src_c' && c.name !== 'Eyetwitch').length).toBe(0);
      expect(learnSteps().filter((st: any) => st.id !== steps[0].id).length).toBe(0);
    });

    it('a single card in hand is still a choice, not an auto-discard or a no-op (mode ' + mode + ')', () => {
      const { s, learnSteps } = dieWithLearn(mode, 1);
      const steps = learnSteps();
      expect(steps.length).toBe(1);
      expect((steps[0].options || []).map((o: any) => String(o.id))).toEqual(expect.arrayContaining(['h1', DECLINE]));
      expect(s.zones.p1.hand.map((c: any) => c.id)).toEqual(['h1']);
    });
  }
});
