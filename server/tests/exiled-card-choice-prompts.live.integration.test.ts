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

// Choices among exiled cards resolved through the live stack and resolution socket path in both Oracle IR modes:
// "Choose an exiled card an opponent owns with a void counter on it" (Dauthi Voidwalker) and "Choose a creature card
// exiled with ~" (Koh) open a TARGET_SELECTION of only the matching exiled cards, and "you may play it this turn"
// grants the permission to the chosen card, with no player_choice gap left behind.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

const VOIDWALKER = 'Choose an exiled card an opponent owns with a void counter on it. You may play it this turn without paying its mana cost.';
const EXILED_WITH = 'Choose a creature card exiled with Choice Spell. You may play it this turn.';
const card = (id: string, name: string, typeLine: string) => ({ id, name, type_line: typeLine, mana_cost: '{1}', cmc: 1, oracle_text: '' });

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

const playable = (g: any, id: string) => {
  const map = (g.state.playableFromExile || {}).p1 || {};
  const inExile = ['p1', 'p2'].flatMap((pid) => g.state.zones[pid].exile || []).find((c: any) => c.id === id);
  return map[id] !== undefined || inExile?.canBePlayedBy === 'p1';
};

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('choose among exiled cards on the live stack (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('offers only opponent-owned exiled cards with a void counter and lets you play the chosen one', async () => {
    const gameId = 'test_am19_voidexile_' + primary;
    const g = await setup(gameId, [], VOIDWALKER);
    g.state.zones.p2.exile = [
      { ...card('ex_void', 'Void Bolt', 'Instant'), owner: 'p2', counters: { void: 1 } },
      { ...card('ex_plain', 'Plain Bolt', 'Instant'), owner: 'p2' },
    ];
    g.state.zones.p1.exile = [{ ...card('ex_mine', 'My Void', 'Instant'), owner: 'p1', counters: { void: 1 } }];
    g.state.zones.p2.exileCount = 2;
    g.state.zones.p1.exileCount = 1;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect((prompt.validTargets || []).map((t: any) => String(t.id))).toEqual(['ex_void']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['ex_void'], cancelled: false });
    expect(errors()).toBe('[]');
    for (const step of queued(gameId).filter((s) => String(s.type) === 'option_choice')) {
      await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections: [String((step.options || [])[0]?.id || 'yes')], cancelled: false });
    }
    expect(playable(g, 'ex_void'), describeQueue(gameId) + JSON.stringify(g.state.playableFromExile)).toBe(true);
    expect(playable(g, 'ex_plain')).toBe(false);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });

  it('offers only creature cards exiled with the source', async () => {
    const gameId = 'test_am19_exiledwith_' + primary;
    const g = await setup(gameId, [], EXILED_WITH);
    g.state.zones.p2.exile = [
      { ...card('ex_linked', 'Linked Bear', 'Creature \u2014 Bear'), owner: 'p2', exiledBy: 'st_choice', exiledWithSourceId: 'st_choice_card' },
      { ...card('ex_linked_spell', 'Linked Bolt', 'Instant'), owner: 'p2', exiledBy: 'st_choice', exiledWithSourceId: 'st_choice_card' },
      { ...card('ex_other', 'Other Bear', 'Creature \u2014 Bear'), owner: 'p2' },
    ];
    g.state.zones.p2.exileCount = 3;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId).find((s) => String(s.type) === 'target_selection');
    expect(prompt, describeQueue(gameId) + JSON.stringify(g.state.oracleAutomationGaps)).toBeTruthy();
    expect((prompt.validTargets || []).map((t: any) => String(t.id))).toEqual(['ex_linked']);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(prompt.id), selections: ['ex_linked'], cancelled: false });
    expect(errors()).toBe('[]');
    for (const step of queued(gameId).filter((s) => String(s.type) === 'option_choice')) {
      await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections: [String((step.options || [])[0]?.id || 'yes')], cancelled: false });
    }
    expect(playable(g, 'ex_linked'), describeQueue(gameId) + JSON.stringify(g.state.playableFromExile)).toBe(true);
    expect(playable(g, 'ex_other')).toBe(false);
    expect(choiceGaps(g), JSON.stringify(g.state.oracleAutomationGaps)).toEqual([]);
    await resetGame(gameId);
  });
});
