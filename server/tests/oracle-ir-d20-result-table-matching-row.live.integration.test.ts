import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// d20 result tables (Power of Persuasion): only the row matching the roll applies.
const TEXT = "Choose target creature an opponent controls, then roll a d20.\n1-9 | Return it to its owner's hand.\n10-19 | Its owner puts it on their choice of the top or bottom of their library.\n20 | Gain control of it until the end of your next turn.";
type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch { /* fresh game */ }
  await deleteGame(gameId);
}
async function setup(gameId: string) {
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
  g.libraries = new Map([['p1', []], ['p2', []]]);
  g.state.battlefield = [{
    id: 'obear', controller: 'p2', owner: 'p2', tapped: false, counters: {}, power: 2, toughness: 2, basePower: 2, baseToughness: 2,
    card: { id: 'obear_c', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2', oracle_text: '' },
  }];
  Object.assign(g.state, { turnPlayer: 'p1', priority: 'p1', activePlayer: 'p1', phase: 'precombatMain', step: 'MAIN1', oracleAutomationGaps: [] });
  g.state.stack = [{
    id: 'sp_pop', type: 'spell', controller: 'p1', owner: 'p1', targets: ['obear'],
    card: { id: 'pop_c', name: 'Power of Persuasion', type_line: 'Sorcery', mana_cost: '{2}{U}', oracle_text: TEXT },
  }];
  return g;
}
function rollWill(result: number) {
  vi.spyOn(Math, 'random').mockReturnValue((result - 1) / 20 + 0.001);
}

describe('d20 result table: only the matching row applies (Power of Persuasion)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  for (const primary of ['1', '0']) {
    describe(`IR primary=${primary}`, () => {
      beforeAll(async () => {
        process.env.ORACLE_IR_SPELL_PRIMARY = primary;
        process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
        await initDb();
        initializePriorityResolutionHandler(io);
      });

      it('roll 5: returns the creature to its owner\'s hand and does not gain control', async () => {
        const gameId = `test_d20_pop_5_${primary}`;
        const g = await setup(gameId);
        rollWill(5);
        resolveTopOfStack(g);
        for (let i = 0; i < 8; i++) await Promise.resolve();
        const debug = JSON.stringify({ bf: g.state.battlefield, h2: g.state.zones.p2.hand, roll: g.state.lastDieRoll });
        expect(g.state.lastDieRoll?.result, debug).toBe(5);
        expect(g.state.battlefield.some((p: any) => p.id === 'obear'), debug).toBe(false);
        expect(g.state.zones.p2.hand.map((c: any) => c.name), debug).toContain('Grizzly Bears');
        await resetGame(gameId);
      });

      it('roll 20: gains control of the creature and does not bounce it', async () => {
        const gameId = `test_d20_pop_20_${primary}`;
        const g = await setup(gameId);
        rollWill(20);
        resolveTopOfStack(g);
        for (let i = 0; i < 8; i++) await Promise.resolve();
        const bear = g.state.battlefield.find((p: any) => p.id === 'obear');
        const debug = JSON.stringify({ bf: g.state.battlefield, h2: g.state.zones.p2.hand, roll: g.state.lastDieRoll });
        expect(g.state.lastDieRoll?.result, debug).toBe(20);
        expect(bear?.controller, debug).toBe('p1');
        expect(g.state.zones.p2.hand, debug).toEqual([]);
        await resetGame(gameId);
      });
    });
  }
});
