import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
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

const WILD_SHAPE_TEXT =
  'Choose one. Until end of turn, target creature you control has that base power and toughness, becomes that creature type, and gains that ability.\n• 1/3 Turtle with hexproof.\n• 1/5 Spider with reach.\n• 3/3 Elephant with trample.';

function creature(id: string, name: string, controller: string) {
  return {
    id,
    name,
    type_line: 'Creature — Bear',
    power: '2',
    toughness: '2',
    zone: 'battlefield',
    controller,
    owner: controller,
    card: { id, name, type_line: 'Creature — Bear', power: '2', toughness: '2' },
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

async function setup(gameId: string, selectedModes: string[]) {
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
  g.state.battlefield = [creature('p1_bear', 'Grizzly Bears', 'p1')];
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
    id: 'st_wild_shape',
    type: 'spell',
    controller: 'p1',
    card: {
      id: 'wild_shape',
      name: 'Wild Shape',
      type_line: 'Instant',
      mana_cost: '{G}',
      cmc: 1,
      oracle_text: WILD_SHAPE_TEXT,
    },
    targets: ['p1_bear'],
    chosenObjectIds: ['p1_bear'],
    selectedModes,
  }];
  return g;
}

function hasKeyword(perm: any, keyword: string): boolean {
  const blob = JSON.stringify(perm || {}).toLowerCase();
  return blob.includes(keyword.toLowerCase());
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Wild Shape until-EOT P/T/type/ability apply (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('applies the Turtle mode: 1/3, Turtle, hexproof until EOT', async () => {
    const ir = parseOracleTextToIR(WILD_SHAPE_TEXT, 'Wild Shape');
    const choose = ir.abilities.flatMap((ability) => ability.steps || []).find((step) => (step as any).kind === 'choose_mode') as any;
    const turtle = (choose?.modes || []).find((mode: any) => /1\/3/.test(String(mode?.raw || mode?.label || '')));
    expect(turtle, `modes=${JSON.stringify(choose?.modes || [])}`).toBeTruthy();

    const gameId = `test_wild_shape_turtle_${primary}`;
    const g = await setup(gameId, [String(turtle.label || turtle.raw)]);
    resolveTopOfStack(g);
    const perm = (g.state.battlefield || []).find((entry: any) => String(entry?.id || '') === 'p1_bear');
    const dump = `perm=${JSON.stringify({
      id: perm?.id,
      p: perm?.effectivePower ?? perm?.basePower ?? perm?.power,
      t: perm?.effectiveToughness ?? perm?.baseToughness ?? perm?.toughness,
      type: perm?.type_line || perm?.card?.type_line,
      keywords: perm?.keywords || perm?.grantedKeywords || perm?.abilities,
    })}; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}; effects=${JSON.stringify((g.state.continuousEffects || g.state.untilEndOfTurnEffects || []).slice?.(0, 8) || g.state.continuousEffects || [])}`;
    expect(perm, dump).toBeTruthy();
    const typeLine = String(perm?.type_line || perm?.card?.type_line || '');
    const power = Number(perm?.effectivePower ?? perm?.basePower ?? perm?.power ?? perm?.card?.power);
    const toughness = Number(perm?.effectiveToughness ?? perm?.baseToughness ?? perm?.toughness ?? perm?.card?.toughness);
    expect(power, dump).toBe(1);
    expect(toughness, dump).toBe(3);
    expect(typeLine, dump).toMatch(/Turtle/i);
    expect(hasKeyword(perm, 'hexproof') || hasKeyword(g.state, 'hexproof'), dump).toBe(true);
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
