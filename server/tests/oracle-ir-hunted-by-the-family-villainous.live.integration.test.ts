import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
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

const HUNTED_TEXT =
  "Choose up to four target creatures you don't control. For each of them, that creature's controller faces a villainous choice — That creature becomes a 1/1 white Human creature and loses all abilities, or you create a token that's a copy of it.";

function creature(id: string, name: string, controller: string) {
  return {
    id,
    name,
    type_line: 'Creature — Beast',
    power: '4',
    toughness: '4',
    zone: 'battlefield',
    controller,
    owner: controller,
    card: { id, name, type_line: 'Creature — Beast', power: '4', toughness: '4' },
  };
}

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
  return (ResolutionQueueManager.getQueue(gameId)?.steps || []).filter((step: any) => {
    const status = String(step?.status || '').toLowerCase();
    return status !== 'completed' && status !== 'cancelled' && status !== 'timed_out';
  });
}

function modeOptions(step: any): any[] {
  return (step?.modes || step?.payload?.modes || step?.options || []) as any[];
}

function stepTargetId(step: any): string {
  return String(step?.villainousTargetId || step?.payload?.villainousTargetId || '').trim();
}

async function answerModeSelection(
  gameId: string,
  handlers: Record<string, (...args: any[]) => any>,
  playerId: string,
  modeId: string,
  targetId?: string,
): Promise<boolean> {
  const step = pendingSteps(gameId).find((entry) => {
    if (String(entry?.type || '').toLowerCase() !== 'mode_selection') return false;
    if (targetId && stepTargetId(entry) && stepTargetId(entry) !== targetId) return false;
    return true;
  });
  if (!step) return false;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  await fn({
    gameId,
    stepId: String(step.id),
    playerId,
    selections: [modeId],
    cancelled: false,
  });
  return true;
}

function describeBoard(g: any, gameId: string): string {
  const bf = g.state.battlefield || [];
  return `bf=${JSON.stringify(bf.map((perm: any) => ({
    id: perm?.id,
    name: perm?.name || perm?.card?.name,
    controller: perm?.controller,
    token: Boolean(perm?.isToken || perm?.token || perm?.card?.isToken),
    p: perm?.effectivePower ?? perm?.basePower ?? perm?.power,
    t: perm?.effectiveToughness ?? perm?.baseToughness ?? perm?.toughness,
    type: perm?.type_line || perm?.card?.type_line,
  })))}; gaps=${JSON.stringify(g.state.oracleAutomationGaps || [])}; steps=${JSON.stringify(pendingSteps(gameId).map((step) => ({
    type: step.type,
    playerId: step.playerId,
    target: stepTargetId(step),
    modes: modeOptions(step).map((mode: any) => mode?.id || mode?.label),
  })))}`;
}

function humanModeLabel(choose: any): string {
  const humanMode = (choose?.modes || []).find((mode: any) => /1\/1/.test(String(mode?.label || mode?.raw || '')));
  expect(humanMode, `choose_mode modes=${JSON.stringify(choose?.modes || [])}`).toBeTruthy();
  return String(humanMode.label || humanMode.raw);
}

function copyModeLabel(choose: any): string {
  const copyMode = (choose?.modes || []).find((mode: any) => /token that's a copy/i.test(String(mode?.label || mode?.raw || '')));
  expect(copyMode, `choose_mode modes=${JSON.stringify(choose?.modes || [])}`).toBeTruthy();
  return String(copyMode.label || copyMode.raw);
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
  const c1 = creature('opp_bear', 'Grizzly Bears', 'p2');
  const c2 = creature('opp_wolf', 'Timber Wolves', 'p2');
  g.state.players = [
    { id: 'p1', name: 'P1', life: 40, library: [], hand: [], graveyard: [], seat: 0 },
    { id: 'p2', name: 'P2', life: 40, library: [], hand: [], graveyard: [], seat: 1 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.battlefield = [c1, c2];
  g.state.zones = {
    p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.activePlayerIndex = 0;
  g.state.turnOrder = ['p1', 'p2'];
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.stack = [{
    id: 'st_hunted',
    type: 'spell',
    controller: 'p1',
    card: {
      id: 'hunted',
      name: 'Hunted by The Family',
      type_line: 'Sorcery',
      mana_cost: '{5}{U}{U}',
      cmc: 7,
      oracle_text: HUNTED_TEXT,
    },
    targets: ['opp_bear', 'opp_wolf'],
  }];
  const p2 = createSocket('p2', gameId);
  registerResolutionHandlers(io, p2.socket as any);
  return { g, p2Handlers: p2.handlers };
}

function parseHuntedChooseMode(): any {
  const ir = parseOracleTextToIR(HUNTED_TEXT, 'Hunted by The Family');
  const choose = ir.abilities.flatMap((ability) => ability.steps || []).find((step) => (step as any).kind === 'choose_mode') as any;
  expect(choose, 'expected a choose_mode step').toBeTruthy();
  expect(choose.perTarget, `expected perTarget; step=${JSON.stringify(choose)}`).toBe(true);
  expect(choose.who, `expected that creature's controller; step=${JSON.stringify(choose)}`).toBe('that_creatures_controller');
  return choose;
}

function assertHuman(perm: any): void {
  const typeLine = String(perm?.type_line || perm?.card?.type_line || '');
  const power = Number(perm?.effectivePower ?? perm?.basePower ?? perm?.power ?? perm?.card?.power);
  const toughness = Number(perm?.effectiveToughness ?? perm?.baseToughness ?? perm?.toughness ?? perm?.card?.toughness);
  expect(typeLine, `${perm.id} type`).toMatch(/Human/i);
  expect(power, `${perm.id} power`).toBe(1);
  expect(toughness, `${perm.id} toughness`).toBe(1);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Hunted by The Family applies the 1/1 Human villainous branch (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('turns the targeted creatures into 1/1 Humans when that branch is chosen by p2', async () => {
    const choose = parseHuntedChooseMode();
    const human = humanModeLabel(choose);
    const gameId = `test_hunted_family_${primary}`;
    const { g, p2Handlers } = await setup(gameId);
    resolveTopOfStack(g);

    const first = pendingSteps(gameId).find((step) => String(step?.type || '').toLowerCase() === 'mode_selection');
    expect(first, `expected first MODE_SELECTION for p2; ${describeBoard(g, gameId)}`).toBeTruthy();
    expect(String(first.playerId), `first chooser should be the creature's controller; ${describeBoard(g, gameId)}`).toBe('p2');
    expect(await answerModeSelection(gameId, p2Handlers, 'p2', human, 'opp_bear')
      || await answerModeSelection(gameId, p2Handlers, 'p2', human), `first answer; ${describeBoard(g, gameId)}`).toBe(true);

    const second = pendingSteps(gameId).find((step) => String(step?.type || '').toLowerCase() === 'mode_selection');
    expect(second, `expected second MODE_SELECTION for p2; ${describeBoard(g, gameId)}`).toBeTruthy();
    expect(String(second.playerId), `second chooser should be the creature's controller; ${describeBoard(g, gameId)}`).toBe('p2');
    expect(await answerModeSelection(gameId, p2Handlers, 'p2', human, 'opp_wolf')
      || await answerModeSelection(gameId, p2Handlers, 'p2', human), `second answer; ${describeBoard(g, gameId)}`).toBe(true);

    const targeted = (g.state.battlefield || []).filter((perm: any) => ['opp_bear', 'opp_wolf'].includes(String(perm?.id || '')));
    expect(targeted, describeBoard(g, gameId)).toHaveLength(2);
    for (const perm of targeted) assertHuman(perm);
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });

  it('applies each creature controller choice only to that creature', async () => {
    const choose = parseHuntedChooseMode();
    const human = humanModeLabel(choose);
    const copy = copyModeLabel(choose);
    const gameId = `test_hunted_family_mixed_${primary}`;
    const { g, p2Handlers } = await setup(gameId);
    resolveTopOfStack(g);

    expect(await answerModeSelection(gameId, p2Handlers, 'p2', human, 'opp_bear')
      || await answerModeSelection(gameId, p2Handlers, 'p2', human), `bear Human; ${describeBoard(g, gameId)}`).toBe(true);
    expect(await answerModeSelection(gameId, p2Handlers, 'p2', copy, 'opp_wolf')
      || await answerModeSelection(gameId, p2Handlers, 'p2', copy), `wolf copy; ${describeBoard(g, gameId)}`).toBe(true);

    const bear = (g.state.battlefield || []).find((perm: any) => String(perm?.id || '') === 'opp_bear');
    const wolf = (g.state.battlefield || []).find((perm: any) => String(perm?.id || '') === 'opp_wolf');
    expect(bear, describeBoard(g, gameId)).toBeTruthy();
    expect(wolf, describeBoard(g, gameId)).toBeTruthy();
    assertHuman(bear);
    const wolfType = String(wolf.type_line || wolf.card?.type_line || '');
    expect(wolfType, `wolf should stay a Beast; ${describeBoard(g, gameId)}`).toMatch(/Beast/i);
    expect(wolfType, `wolf should not become Human; ${describeBoard(g, gameId)}`).not.toMatch(/Human/i);
    expect(Number(wolf.effectivePower ?? wolf.basePower ?? wolf.power ?? wolf.card?.power)).toBe(4);
    expect(String(wolf.controller)).toBe('p2');
    const copies = (g.state.battlefield || []).filter((perm: any) => {
      const id = String(perm?.id || '');
      if (id === 'opp_bear' || id === 'opp_wolf') return false;
      const name = String(perm?.name || perm?.card?.name || '');
      return /Timber Wolves/i.test(name) && String(perm?.controller) === 'p1';
    });
    expect(copies, `expected a p1 copy of the wolf; ${describeBoard(g, gameId)}`).not.toHaveLength(0);
    expect(g.state.oracleAutomationGaps || []).toEqual([]);
    await resetGame(gameId);
  });
});
