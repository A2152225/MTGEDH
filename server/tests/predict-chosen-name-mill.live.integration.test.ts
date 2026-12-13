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

// Predict ("Choose a card name, then target player mills a card. If a card with the chosen name was milled this
// way, you draw two cards. Otherwise, you draw a card.") cast and resolved on the live stack in both Oracle IR modes:
// the card-name answer finishes the spell (it leaves the stack once, into the graveyard), and the draw count follows
// whether the milled card has the chosen name.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };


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

const PREDICT = 'Choose a card name, then target player mills a card. If a card with the chosen name was milled this way, you draw two cards. Otherwise, you draw a card.';
const land = (id: string, name: string) => ({ id, name, type_line: 'Basic Land \u2014 ' + name, oracle_text: '' });

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('chosen-name mill condition and spell finish (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  async function castPredict(gameId: string, milledName: string, chosenName: string) {
    const g = await setup(gameId, [], PREDICT);
    g.state.stack[0].targets = ['p2'];
    g.state.stack[0].card.name = 'Predict Spell';
    g.state.zones.p1.library = Array.from({ length: 6 }, (_, i) => land('own_' + i, 'Plains'));
    g.state.zones.p1.libraryCount = 6;
    g.state.zones.p2.library = Array.from({ length: 6 }, (_, i) => land('opp_' + i, milledName));
    g.state.zones.p2.libraryCount = 6;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'card_name_choice');
    expect(prompt, describeQueue(gameId)).toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: [chosenName], cancelled: false });
    expect(errors()).toBe('[]');
    return g;
  }

  it('draws two when the milled card has the chosen name, and the spell leaves the stack', async () => {
    const gameId = 'test_am26_predict_hit_' + primary;
    const g = await castPredict(gameId, 'Forest', 'Forest');
    expect((g.state.zones.p2.graveyard || []).map((c: any) => c.name)).toEqual(['Forest']);
    expect((g.state.zones.p1.hand || []).length, describeQueue(gameId)).toBe(2);
    expect(g.state.stack, describeQueue(gameId)).toEqual([]);
    expect((g.state.zones.p1.graveyard || []).filter((c: any) => c.id === 'st_choice_card').length).toBe(1);
    await resetGame(gameId);
  });

  it('draws one when the milled card does not have the chosen name, and the spell leaves the stack', async () => {
    const gameId = 'test_am26_predict_miss_' + primary;
    const g = await castPredict(gameId, 'Mountain', 'Forest');
    expect((g.state.zones.p2.graveyard || []).map((c: any) => c.name)).toEqual(['Mountain']);
    expect((g.state.zones.p1.hand || []).length, describeQueue(gameId)).toBe(1);
    expect(g.state.stack, describeQueue(gameId)).toEqual([]);
    expect((g.state.zones.p1.graveyard || []).filter((c: any) => c.id === 'st_choice_card').length).toBe(1);
    await resetGame(gameId);
  });
});
