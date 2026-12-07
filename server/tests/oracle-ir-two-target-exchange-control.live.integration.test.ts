import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type GameKey = Parameters<typeof games.delete>[0];

const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: (...args: any[]) => any) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function pendingSteps(gameId: string): any[] {
  return (ResolutionQueueManager.getQueue(gameId)?.steps || []) as any[];
}

async function answerMayYes(gameId: string, handlers: Record<string, (...args: any[]) => any>): Promise<boolean> {
  const mayPrompt = pendingSteps(gameId).find((step) => {
    if (String(step?.type || '') !== 'option_choice') return false;
    const ids = (step.options || []).map((entry: any) => String(entry?.id || ''));
    return ids.includes('yes');
  });
  if (!mayPrompt) return false;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  await fn({
    gameId,
    stepId: String(mayPrompt.id),
    playerId: 'p1',
    selections: ['yes'],
    cancelled: false,
  });
  return true;
}

async function answerTargetSelection(gameId: string, handlers: Record<string, (...args: any[]) => any>, targetId: string): Promise<boolean> {
  const step = pendingSteps(gameId).find((entry) => {
    if (String(entry?.type || '') !== 'target_selection') return false;
    if (entry.completed === true || entry.resolved === true) return false;
    if (String(entry.status || '') === 'completed') return false;
    const valid = (entry.validTargets || []).map((item: any) => String(item?.id || item || ''));
    return valid.includes(targetId) || valid.length === 0;
  });
  if (!step) return false;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  await fn({
    gameId,
    stepId: String(step.id),
    playerId: 'p1',
    selections: [targetId],
    cancelled: false,
  });
  return true;
}


const VEDALKEN_TEXT = 'When this creature enters, exchange control of target land you control and target land an opponent controls.';
const KITSUNE_TEXT = "Whenever Kitsune enters or deals combat damage to a player, you may exchange control of two other target creatures controlled by different players.";

function permanent(id: string, name: string, typeLine: string, controller: string) {
  return {
    id,
    name,
    type_line: typeLine,
    zone: 'battlefield',
    controller,
    owner: controller,
    card: { id, name, type_line: typeLine },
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

async function setup(gameId: string, battlefield: any[], trigger: { name: string; text: string; sourceId: string; targets: string[] }) {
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
  g.state.battlefield = battlefield;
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
    id: 'st_exchange',
    type: 'triggered_ability',
    controller: 'p1',
    source: trigger.sourceId,
    sourceId: trigger.sourceId,
    sourceName: trigger.name,
    name: trigger.name,
    effect: trigger.text,
    description: trigger.text,
    oracle_text: trigger.text,
    requiresTarget: true,
    needsTargetSelection: true,
    minTargets: 2,
    maxTargets: 2,
    targets: trigger.targets,
    chosenObjectIds: trigger.targets,
  }];
  return g;
}

function controllerOf(g: any, id: string): string {
  const perm = (g.state.battlefield || []).find((entry: any) => String(entry?.id || '') === id);
  return String(perm?.controller || '');
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('two-target exchange_control (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('Vedalken Plotter exchanges a land you control with an opponent land', async () => {
    const gameId = `test_vedalken_exchange_${primary}`;
    const g = await setup(gameId, [
      permanent('plotter', 'Vedalken Plotter', 'Creature — Vedalken Wizard', 'p1'),
      permanent('p1_land', 'Forest', 'Basic Land — Forest', 'p1'),
      permanent('p2_land', 'Island', 'Basic Land — Island', 'p2'),
    ], { name: 'Vedalken Plotter', text: VEDALKEN_TEXT, sourceId: 'plotter', targets: ['p1_land', 'p2_land'] });
    resolveTopOfStack(g);
    expect(controllerOf(g, 'p1_land'), `gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`).toBe('p2');
    expect(controllerOf(g, 'p2_land')).toBe('p1');
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });

  it('Kitsune exchanges two other creatures controlled by different players', async () => {
    const gameId = `test_kitsune_exchange_${primary}`;
    const g = await setup(gameId, [
      permanent('kitsune', "Kitsune, Dragon's Daughter", 'Legendary Creature — Fox Warlock Avatar', 'p1'),
      permanent('p1_bear', 'Grizzly Bears', 'Creature — Bear', 'p1'),
      permanent('p2_wolf', 'Timber Wolves', 'Creature — Wolf', 'p2'),
    ], { name: "Kitsune, Dragon's Daughter", text: KITSUNE_TEXT, sourceId: 'kitsune', targets: [] });
    const { socket, handlers } = createSocket('p1', gameId);
    registerResolutionHandlers(io, socket as any);
    resolveTopOfStack(g);
    const first = await answerTargetSelection(gameId, handlers, 'p1_bear');
    const second = await answerTargetSelection(gameId, handlers, 'p2_wolf');
    expect(first && second, `expected two target_selections; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])} steps=${JSON.stringify(pendingSteps(gameId).map((s: any) => ({ type: s.type, valid: (s.validTargets || []).map((t: any) => t.id || t) })))}`).toBe(true);
    const answered = await answerMayYes(gameId, handlers);
    expect(answered, `expected option_choice yes; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])} steps=${JSON.stringify(pendingSteps(gameId).map((s) => s.type))}`).toBe(true);
    expect(controllerOf(g, 'p1_bear'), `gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}`).toBe('p2');
    expect(controllerOf(g, 'p2_wolf')).toBe('p1');
    expect(controllerOf(g, 'kitsune')).toBe('p1');
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
