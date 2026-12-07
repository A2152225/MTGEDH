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

const GLAMER_TEXT =
  'When this creature enters, attach all Auras enchanting target permanent to another permanent with the same controller.';

function permanent(id: string, name: string, typeLine: string, controller: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    type_line: typeLine,
    zone: 'battlefield',
    controller,
    owner: controller,
    card: { id, name, type_line: typeLine, oracle_text: String(extra.oracle_text || '') },
    ...extra,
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
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [
    permanent('glamer', 'Glamer Spinners', 'Creature — Faerie Wizard', 'p1'),
    permanent('p1_bear', 'Grizzly Bears', 'Creature — Bear', 'p1'),
    permanent('p1_wolf', 'Timber Wolves', 'Creature — Wolf', 'p1'),
    permanent('p1_aura', 'Pacifism', 'Enchantment — Aura', 'p1', {
      attachedTo: 'p1_bear',
      oracle_text: 'Enchant creature\nEnchanted creature can\'t attack or block.',
    }),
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
    id: 'st_glamer',
    type: 'triggered_ability',
    controller: 'p1',
    source: 'glamer',
    sourceId: 'glamer',
    sourceName: 'Glamer Spinners',
    name: 'Glamer Spinners',
    effect: GLAMER_TEXT,
    description: GLAMER_TEXT,
    oracle_text: GLAMER_TEXT,
    requiresTarget: true,
    needsTargetSelection: true,
    minTargets: 2,
    maxTargets: 2,
    targets: ['p1_bear', 'p1_wolf'],
    chosenObjectIds: ['p1_bear', 'p1_wolf'],
  }];
  return g;
}

function byId(g: any, id: string): any {
  return (g.state.battlefield || []).find((entry: any) => String(entry?.id || '') === id);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Glamer Spinners attach-all-Auras (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('moves all Auras from the first target to another permanent with the same controller', async () => {
    const gameId = `test_glamer_attach_${primary}`;
    const g = await setup(gameId);
    expect(byId(g, 'p1_aura')?.attachedTo).toBe('p1_bear');
    resolveTopOfStack(g);
    expect(byId(g, 'p1_aura')?.attachedTo, `gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`).toBe('p1_wolf');
    expect(byId(g, 'p1_bear')?.controller).toBe('p1');
    expect(byId(g, 'p1_wolf')?.controller).toBe('p1');
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
