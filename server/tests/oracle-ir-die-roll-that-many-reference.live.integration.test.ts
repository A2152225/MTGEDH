import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "Roll a six-sided die ... that many / that much": the amount is the die result.
const CUSTOMER = 'roll a six-sided die. If the result is 3 or less, you lose that much life.';
const ACROBATS = 'roll a six-sided die. Put that many +1/+1 counters on this creature.';
type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch { /* fresh game */ }
  await deleteGame(gameId);
}
async function setup(gameId: string, name: string, effect: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  g.state.battlefield = [{
    id: 'src', controller: 'p1', owner: 'p1', tapped: false, counters: {}, power: 2, toughness: 2, basePower: 2, baseToughness: 2,
    card: { id: 'src_c', name, type_line: 'Creature \u2014 Human', power: '2', toughness: '2', oracle_text: '' },
  }];
  Object.assign(g.state, { turnPlayer: 'p1', priority: 'p1', activePlayer: 'p1', phase: 'precombatMain', step: 'MAIN1', oracleAutomationGaps: [] });
  g.state.stack = [{
    id: 'st_roll', type: 'triggered_ability', controller: 'p1', source: 'src', sourceId: 'src', permanentId: 'src',
    sourceName: name, name, triggerType: 'etb', effect, description: effect, targets: [],
  }];
  return g;
}
function rollWill(result: number) {
  vi.spyOn(Math, 'random').mockReturnValue((result - 1) / 6 + 0.001);
}
const lifeOf = (g: any) => g.state.life?.p1 ?? g.state.players.find((p: any) => p.id === 'p1')?.life;

describe('die roll result is "that many / that much"', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  for (const primary of ['1', '0']) {
    describe(`IR primary=${primary}`, () => {
      beforeAll(async () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = primary;
        process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
        await initDb();
        initializePriorityResolutionHandler(io);
      });

      it('Dissatisfied Customer: roll 2 loses 2 life, no gap', async () => {
        const gameId = `test_die_that_much_2_${primary}`;
        const g = await setup(gameId, 'Dissatisfied Customer', CUSTOMER);
        rollWill(2);
        resolveTopOfStack(g);
        const debug = JSON.stringify({ life: g.state.life, gaps: g.state.oracleAutomationGaps, roll: g.state.lastDieRoll });
        expect(lifeOf(g), debug).toBe(38);
        expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
        await resetGame(gameId);
      });

      it('Dissatisfied Customer: roll 5 loses nothing', async () => {
        const gameId = `test_die_that_much_5_${primary}`;
        const g = await setup(gameId, 'Dissatisfied Customer', CUSTOMER);
        rollWill(5);
        resolveTopOfStack(g);
        expect(lifeOf(g)).toBe(40);
        await resetGame(gameId);
      });

      it('Atomwheel Acrobats: roll 4 puts four +1/+1 counters, no gap', async () => {
        const gameId = `test_die_that_many_4_${primary}`;
        const g = await setup(gameId, 'Atomwheel Acrobats', ACROBATS);
        rollWill(4);
        resolveTopOfStack(g);
        const src = g.state.battlefield.find((p: any) => p.id === 'src');
        const debug = JSON.stringify({ src, gaps: g.state.oracleAutomationGaps, roll: g.state.lastDieRoll });
        expect(Number(src?.counters?.['+1/+1'] || 0), debug).toBe(4);
        expect(g.state.oracleAutomationGaps || [], debug).toEqual([]);
        await resetGame(gameId);
      });
    });
  }
});
