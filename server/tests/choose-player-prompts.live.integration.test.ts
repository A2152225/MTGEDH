import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "Choose a player" / "Choose an opponent" spell choices resolved through the live stack and resolution socket path in
// both Oracle IR modes: the choice opens a TARGET_SELECTION over players (not targeting), the answer is "that player"
// for the rest of the spell, the AI suggestion is the controller for a benefit and an opponent for a harm, and no
// player_choice gap is left behind (Spectral Searchlight, Valleymaker).

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const CHOOSE_PLAYER_GAIN = 'Choose a player. That player gains 5 life.';
const CHOOSE_OPPONENT_LOSE = 'Choose an opponent. That player loses 3 life.';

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
function socketFor(gameId: string, playerId = 'p1') {
  emitted.length = 0;
  const handlers: Record<string, Function> = {};
  const socket: any = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  };
  const sockIo: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } };
  registerResolutionHandlers(sockIo, socket);
  registerGameActions(sockIo, socket);
  registerInteractionHandlers(sockIo, socket);
  return handlers;
}

const queued = (gameId: string) => (ResolutionQueueManager.getQueue(gameId).steps || []) as any[];
const describeQueue = (gameId: string) => JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description));
const choiceGaps = (g: any) => (g.state.oracleAutomationGaps || []).filter((gap: any) => String(gap.stepKind || '') === 'player_choice');
const onBattlefield = (g: any) => (g.state.battlefield || []).map((p: any) => p.id).sort();
const errors = () => JSON.stringify(emitted.filter((e) => e.event === 'error'));

const lifeOf = (g: any, pid: string) => Number((g.state.players || []).find((p: any) => p.id === pid)?.life ?? g.state.life?.[pid]);

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('choose a player on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('"choose a player" lists every player, suggests the controller for a benefit, and the answer is "that player"', async () => {
    const gameId = 'test_am19_chooseplayer_' + primary;
    const g = await setup(gameId, [], CHOOSE_PLAYER_GAIN);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect(String(prompt.playerId)).toBe('p1');
    expect((prompt.validTargets || []).map((t: any) => String(t.id)).sort()).toEqual(['p1', 'p2']);
    expect(prompt.aiSuggestedSelections).toEqual(['p1']);
    expect(lifeOf(g, 'p2')).toBe(40);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['p2'], cancelled: false });
    expect(errors()).toBe('[]');
    expect(lifeOf(g, 'p2'), describeQueue(gameId)).toBe(45);
    expect(lifeOf(g, 'p1')).toBe(40);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('"choose an opponent" offers only opponents and the chosen opponent is "that player"', async () => {
    const gameId = 'test_am19_chooseopp_' + primary;
    const g = await setup(gameId, [], CHOOSE_OPPONENT_LOSE);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    // The Effect Program PLAYER_CHOICE (validPlayers) answers this one; a generic player TARGET_SELECTION would also do.
    const prompt = queued(gameId).find((s) => String(s.type) === 'player_choice' || String(s.type) === 'target_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    const offered = (prompt.validTargets || prompt.validPlayers || []).map((t: any) => String(t.id));
    expect(offered, JSON.stringify(prompt).slice(0, 1500)).toEqual(['p2']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['p2'], cancelled: false });
    expect(errors()).toBe('[]');
    expect(lifeOf(g, 'p2'), describeQueue(gameId)).toBe(37);
    expect(lifeOf(g, 'p1')).toBe(40);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });
  it('"that player adds one mana of any color they choose" asks the chosen player for the colour (Spectral Searchlight)', async () => {
    const gameId = 'test_am19_choosemana_' + primary;
    const searchlight = {
      id: 'perm_searchlight', controller: 'p1', owner: 'p1', tapped: false, counters: {},
      card: { id: 'perm_searchlight', name: 'Spectral Searchlight', type_line: 'Artifact', mana_cost: '{3}', cmc: 3, oracle_text: '{T}: Choose a player. That player adds one mana of any color they choose.' },
    };
    const g = await setup(gameId, [searchlight], '');
    g.state.stack = [];
    const handlers = socketFor(gameId);
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'perm_searchlight', abilityId: 'perm_searchlight-ability-0' });
    expect(errors()).toBe('[]');
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['p2'], cancelled: false });
    expect(errors()).toBe('[]');
    const colour = queued(gameId).find((s) => String(s.type) === 'mana_color_selection');
    expect(colour, describeQueue(gameId)).toBeTruthy();
    expect(String(colour.playerId)).toBe('p2');
    const p2Handlers = socketFor(gameId, 'p2');
    await p2Handlers['submitResolutionResponse']({ gameId, stepId: String(colour.id), selections: 'red', cancelled: false });
    expect(errors()).toBe('[]');
    expect(Number(g.state.manaPool?.p2?.red || 0), JSON.stringify(g.state.manaPool)).toBe(1);
    expect(Number(g.state.manaPool?.p1?.red || 0)).toBe(0);
    await resetGame(gameId);
  });
});
