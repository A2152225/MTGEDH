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

const SUPPLANT_TEXT = "Return target creature to its owner's hand. You create a token that's a copy of that creature.";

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
  const giant = {
    id: 'hill_giant',
    name: 'Hill Giant',
    type_line: 'Creature — Giant',
    power: '3',
    toughness: '3',
    cmc: 4,
    zone: 'battlefield',
    controller: 'p2',
    owner: 'p2',
    card: {
      id: 'hill_giant',
      name: 'Hill Giant',
      type_line: 'Creature — Giant',
      power: '3',
      toughness: '3',
    },
  };
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [giant];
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
    id: 'st_supplant',
    type: 'spell',
    controller: 'p1',
    card: {
      id: 'supplant',
      name: 'Supplant Form',
      type_line: 'Instant',
      mana_cost: '{4}{U}{U}',
      cmc: 6,
      oracle_text: SUPPLANT_TEXT,
    },
    targets: ['hill_giant'],
  }];
  return g;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Supplant Form bounces the target and makes a token copy (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('returns the creature and creates a copy token under the caster with no copy-source gap', async () => {
    const gameId = `test_supplant_form_${primary}`;
    const g = await setup(gameId);
    resolveTopOfStack(g);
    const bf = g.state.battlefield || [];
    const p2Hand = [
      ...((g.state.players || []).find((player: any) => player.id === 'p2')?.hand || []),
      ...((g.state.zones?.p2?.hand || [])),
    ];
    const bounced = p2Hand.some((card: any) => String(card?.id || card?.card?.id || '').includes('hill_giant') || String(card?.name || '') === 'Hill Giant');
    const copyToken = bf.find((perm: any) => {
      const name = String(perm?.name || perm?.card?.name || '');
      const isToken = Boolean(perm?.isToken || perm?.card?.isToken || /\btoken\b/i.test(String(perm?.type_line || perm?.card?.type_line || '')));
      return name === 'Hill Giant' && (isToken || String(perm?.controller) === 'p1');
    });
    expect(
      bounced,
      `hand=${JSON.stringify(p2Hand.map((c: any) => ({ id: c?.id, name: c?.name })))}; bf=${JSON.stringify(bf.map((perm: any) => ({ id: perm?.id, name: perm?.name || perm?.card?.name, ctrl: perm?.controller, token: perm?.isToken })))}; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`,
    ).toBe(true);
    expect(copyToken, `expected a Hill Giant token on the battlefield; bf=${JSON.stringify(bf.map((perm: any) => ({ id: perm?.id, name: perm?.name || perm?.card?.name, ctrl: perm?.controller, token: perm?.isToken })))}; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`).toBeTruthy();
    expect(String(copyToken.controller)).toBe('p1');
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
