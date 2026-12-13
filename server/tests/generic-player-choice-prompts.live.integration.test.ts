import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// Generic "choose a number / choose a <permanent> you control" spell choices resolved through the live stack and
// resolution socket path in both Oracle IR modes: the choice opens the shared X_VALUE_SELECTION / TARGET_SELECTION
// prompt, the answer feeds the rest of the spell, and no player_choice gap is left behind. Multi-player choose
// families ("then each other player chooses ... this way") keep their gap instead of a one-player prompt.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const EXPEL = 'Choose a number between 0 and 10. Destroy all creatures with power greater than or equal to the chosen number.';
const PROTECT_ONE = 'Choose a creature you control. It gains indestructible until end of turn. Destroy all creatures.';
const FORTUNATE_FEW = "Choose a nonland permanent you don't control, then each other player chooses a nonland permanent they don't control that hasn't been chosen this way. Destroy all other nonland permanents.";

const creature = (id: string, name: string, controller: string, power: number) => ({
  id, controller, owner: controller, tapped: false, counters: {},
  card: { id, name, type_line: 'Creature \u2014 Beast', mana_cost: '{2}', cmc: 2, power: String(power), toughness: String(power), oracle_text: '' },
});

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

const zones = () => ({ hand: [], graveyard: [], exile: [], library: [], handCount: 0, graveyardCount: 0, exileCount: 0, libraryCount: 0 });

async function setup(gameId: string, battlefield: any[], oracle: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const g: any = ensureGame(gameId);
  g.gameId = gameId;
  games.set(gameId as GameKey, g);
  g.state.players = [
    { id: 'p1', name: 'P1', spectator: false, life: 40 },
    { id: 'p2', name: 'P2', spectator: false, life: 40 },
  ];
  g.state.life = { p1: 40, p2: 40 };
  g.state.zones = { p1: zones(), p2: zones() };
  g.state.turnPlayer = 'p1';
  g.state.priority = 'p1';
  g.state.activePlayer = 'p1';
  g.state.phase = 'precombatMain';
  g.state.step = 'MAIN1';
  g.state.oracleAutomationGaps = [];
  g.state.battlefield = battlefield;
  g.state.stack = [{
    id: 'st_choice', type: 'spell', controller: 'p1', targets: [],
    card: { id: 'st_choice_card', name: 'Choice Spell', type_line: 'Sorcery', mana_cost: '{3}', cmc: 3, oracle_text: oracle },
  }];
  return g;
}

const emitted: any[] = [];
function socketFor(gameId: string) {
  emitted.length = 0;
  const handlers: Record<string, Function> = {};
  const socket: any = {
    data: { playerId: 'p1', spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  };
  const sockIo: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } };
  registerResolutionHandlers(sockIo, socket);
  registerGameActions(sockIo, socket);
  return handlers;
}

const queued = (gameId: string) => (ResolutionQueueManager.getQueue(gameId).steps || []) as any[];
const describeQueue = (gameId: string) => JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description));
const choiceGaps = (g: any) => (g.state.oracleAutomationGaps || []).filter((gap: any) => String(gap.stepKind || '') === 'player_choice');
const onBattlefield = (g: any) => (g.state.battlefield || []).map((p: any) => p.id).sort();
const errors = () => JSON.stringify(emitted.filter((e) => e.event === 'error'));

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('generic player choices on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('"choose a number between 0 and 10" opens the number prompt and the chosen number drives the destroy', async () => {
    const gameId = 'test_am19_number_' + primary;
    const g = await setup(gameId, [
      creature('cn_bear', 'Bear', 'p1', 2),
      creature('cn_giant', 'Giant', 'p2', 3),
      creature('cn_wurm', 'Wurm', 'p2', 6),
    ], EXPEL);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'x_value_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect(String(prompt.playerId)).toBe('p1');
    expect(Number(prompt.minValue)).toBe(0);
    expect(Number(prompt.maxValue)).toBe(10);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: 3, cancelled: false });
    expect(errors()).toBe('[]');
    expect(onBattlefield(g), describeQueue(gameId)).toEqual(['cn_bear']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"choose a creature you control" opens a target prompt over your creatures and binds the chosen creature', async () => {
    const gameId = 'test_am19_permanent_' + primary;
    const g = await setup(gameId, [
      creature('cp_bear', 'Bear', 'p1', 2),
      creature('cp_elk', 'Elk', 'p1', 3),
      creature('cp_giant', 'Giant', 'p2', 3),
    ], PROTECT_ONE);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect(String(prompt.playerId)).toBe('p1');
    const ids = (prompt.validTargets || []).map((t: any) => String(t.id)).sort();
    expect(ids).toEqual(['cp_bear', 'cp_elk']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['cp_elk'], cancelled: false });
    expect(errors()).toBe('[]');
    expect(onBattlefield(g), describeQueue(gameId)).toEqual(['cp_elk']);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('a multi-player choose family keeps its gap instead of a one-player permanent prompt', async () => {
    const gameId = 'test_am19_multichoose_' + primary;
    const g = await setup(gameId, [creature('mf_bear', 'Bear', 'p1', 2), creature('mf_giant', 'Giant', 'p2', 3)], FORTUNATE_FEW);
    socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const generic = queued(gameId).filter((s) => JSON.stringify(s.oracleIrAnsweredGapRaws || []).includes('nonland permanent'));
    expect(generic, describeQueue(gameId)).toEqual([]);
    await resetGame(gameId);
  });
});
