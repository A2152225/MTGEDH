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

const ABERRANT_TEXT =
  'Put one, two, or three target creature cards from graveyards onto the battlefield under your control. Each of them enters with an additional -1/-1 counter on it.';

function gyCreature(id: string, name: string, owner: string) {
  return {
    id,
    name,
    type_line: 'Creature — Beast',
    power: '3',
    toughness: '3',
    cmc: 3,
    zone: 'graveyard',
    owner,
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
  const gy1 = gyCreature('gy_bear', 'Grizzly Bears', 'p1');
  const gy2 = gyCreature('gy_wolf', 'Timber Wolves', 'p2');
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [gy1], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [gy2], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [gy1], graveyardCount: 1, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [gy2], graveyardCount: 1, exile: [], exileCount: 0 },
  };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.stack = [{
    id: 'st_aberrant',
    type: 'spell',
    controller: 'p1',
    card: {
      id: 'aberrant',
      name: 'Aberrant Return',
      type_line: 'Sorcery',
      mana_cost: '{1}{B}',
      cmc: 2,
      oracle_text: ABERRANT_TEXT,
    },
    targets: ['gy_bear', 'gy_wolf'],
  }];
  return g;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Aberrant Return puts targeted graveyard creatures onto the battlefield (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('returns the targeted creature cards under your control with a -1/-1 counter', async () => {
    const gameId = `test_aberrant_return_${primary}`;
    const g = await setup(gameId);
    resolveTopOfStack(g);
    const bf = g.state.battlefield || [];
    const sourceIds = bf.map((perm: any) => {
      const id = String(perm?.id || '');
      const cardId = String(perm?.card?.id || '');
      if (id.includes('gy_bear') || cardId.includes('gy_bear')) return 'gy_bear';
      if (id.includes('gy_wolf') || cardId.includes('gy_wolf')) return 'gy_wolf';
      return id || cardId;
    }).sort();
    expect(
      sourceIds,
      `battlefield=${JSON.stringify(bf.map((perm: any) => ({ id: perm?.id, ctrl: perm?.controller, counters: perm?.counters })))}; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}; gy1=${JSON.stringify((g.state.zones?.p1?.graveyard || []).map((c: any) => c.id))}`,
    ).toEqual(['gy_bear', 'gy_wolf']);
    for (const perm of bf) {
      expect(String(perm.controller), `${perm.id} controller`).toBe('p1');
      expect(Number(perm?.counters?.['-1/-1'] || 0), `${perm.id} -1/-1`).toBe(1);
    }
    expect((g.state.zones?.p1?.graveyard || []).map((c: any) => c.id)).not.toContain('gy_bear');
    expect((g.state.zones?.p2?.graveyard || []).map((c: any) => c.id)).not.toContain('gy_wolf');
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
