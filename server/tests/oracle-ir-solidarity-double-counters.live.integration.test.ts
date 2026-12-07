import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type GameKey = Parameters<typeof games.delete>[0];

const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const SOLIDARITY_TEXT =
  'Strive — This spell costs {2}{W} more to cast for each target beyond the first.\nChoose any number of target creatures. Double the number of +1/+1 counters on each of them.';

function creature(id: string, name: string, controller: string, plusOne: number) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    counters: { '+1/+1': plusOne },
    card: {
      id: `${id}_card`,
      name,
      type_line: 'Creature',
      power: '2',
      toughness: '2',
    },
  };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

async function setup(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [
    creature('c1', 'Bear', 'p1', 2),
    creature('c2', 'Wolf', 'p2', 1),
  ];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.stack = [{
    id: 'st_solidarity',
    type: 'spell',
    controller: 'p1',
    card: {
      id: 'solidarity',
      name: 'Solidarity of Heroes',
      type_line: 'Instant',
      mana_cost: '{1}{W}',
      cmc: 2,
      oracle_text: SOLIDARITY_TEXT,
    },
    targets: ['c1', 'c2'],
  }];
  return g;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Solidarity of Heroes doubles +1/+1 counters on bound targets (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('doubles existing +1/+1 counters on each targeted creature', async () => {
    const gameId = `test_solidarity_double_counters_${primary}`;
    const g = await setup(gameId);
    resolveTopOfStack(g);
    const counters = Object.fromEntries(
      (g.state.battlefield || []).map((perm: any) => [perm.id, Number(perm?.counters?.['+1/+1'] || 0)]),
    );
    expect(
      counters,
      `counters=${JSON.stringify(counters)}; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`,
    ).toEqual({ c1: 4, c2: 2 });
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
