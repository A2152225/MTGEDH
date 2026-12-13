import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { persistAndResolveTopOfStack } from '../src/socket/util-handlers/appendGameEvent.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { chooseAIOptionSelectionsForStep } from '../src/socket/ai-handlers/aiOptionChoiceHandlers.js';
import GameManager from '../src/GameManager.js';

// "When this enters, sacrifice it unless you <action cost>" (Karoo / Lairs return a land, Balduvian Horde
// discards at random, Scythe Tiger sacrifices a land, War Elemental's damage condition) resolved through the
// live stack and resolution socket path in both Oracle IR modes: a payable cost opens a pay-vs-sacrifice
// OPTION_CHOICE (then a pick when more objects qualify than needed), paying keeps the permanent and moves the
// chosen objects, declining or an unpayable cost sacrifices it, and the AI pays an affordable cost. A mana
// "unless you pay {2}" paid from untapped lands is charged once and keeps the permanent.

type GameKey = Parameters<typeof games.delete>[0];
const io: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map() } };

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

const zones = () => ({ hand: [] as any[], graveyard: [] as any[], exile: [], library: [], handCount: 0, graveyardCount: 0, exileCount: 0, libraryCount: 0 });
const land = (id: string, name: string) => ({
  id, controller: 'p1', owner: 'p1', tapped: false, counters: {},
  card: { id, name, type_line: 'Basic Land \u2014 ' + name, oracle_text: name === 'Plains' ? '({T}: Add {W}.)' : name === 'Forest' ? '({T}: Add {G}.)' : '' },
});
const handCard = (id: string, name: string, typeLine: string) => ({ id, name, type_line: typeLine, oracle_text: '', zone: 'hand' });

async function setup(gameId: string, sourceTypeLine: string, text: string, others: any[]) {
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
  const source = {
    id: 'perm_src', controller: 'p1', owner: 'p1', tapped: false, counters: {},
    card: { id: 'perm_src', name: 'Unless Thing', type_line: sourceTypeLine, mana_cost: '{3}', cmc: 3, power: '3', toughness: '3', oracle_text: 'When this permanent enters, ' + text },
  };
  g.state.battlefield = [source, ...others];
  g.state.stack = [{
    id: 'trg_src', type: 'triggered_ability', controller: 'p1', source: 'perm_src', permanentId: 'perm_src',
    sourceName: 'Unless Thing', description: text, effect: text, triggerType: 'etb', mandatory: true,
  }];
  return g;
}

function socketFor(gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket: any = {
    data: { playerId: 'p1', spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: () => {},
  };
  const sockIo: any = { to: () => ({ emit: () => {} }), emit: () => {}, sockets: { sockets: new Map([['s0', socket]]) } };
  registerResolutionHandlers(sockIo, socket);
  registerGameActions(sockIo, socket);
  return handlers;
}

const queued = (gameId: string) => (ResolutionQueueManager.getQueue(gameId).steps || []) as any[];
const describeQueue = (gameId: string) => JSON.stringify(queued(gameId).map((s) => s.type + ':' + s.description));
const onBattlefield = (g: any) => (g.state.battlefield || []).map((p: any) => p.id).sort();
const ids = (cards: any[] | undefined) => (cards || []).map((c: any) => String(c?.id || '')).sort();

async function answer(handlers: Record<string, Function>, gameId: string, selections: string[]) {
  const step = queued(gameId)[0];
  expect(step, 'expected a pending prompt; queue=' + describeQueue(gameId)).toBeTruthy();
  await handlers['submitResolutionResponse']({ gameId, stepId: String(step.id), selections, cancelled: false });
}

function expectResolvedTrigger(g: any) {
  expect((g.state.stack || []).map((s: any) => s.id)).toEqual([]);
}

const RETURN_PLAINS = "sacrifice it unless you return an untapped Plains you control to its owner's hand.";

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('sacrifice unless you <action cost> (%s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });

  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('paying returns the only untapped Plains and keeps the land', async () => {
    const gameId = 'am26_unless_pay_' + primary;
    const g = await setup(gameId, 'Land', RETURN_PLAINS, [land('pl1', 'Plains'), land('fo1', 'Forest')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId)[0];
    expect(prompt?.unlessActionCostChoice, describeQueue(gameId)).toBe(true);
    expect((prompt.options || []).map((o: any) => o.id)).toEqual(['pay_cost', 'sacrifice']);
    expect(chooseAIOptionSelectionsForStep(g, 'p1' as any, prompt).selections).toEqual(['pay_cost']);
    await answer(handlers, gameId, ['pay_cost']);
    expect(onBattlefield(g)).toEqual(['fo1', 'perm_src']);
    expect(ids(g.state.zones.p1.hand)).toEqual(['pl1']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual([]);
    expect(queued(gameId)).toEqual([]);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('declining sacrifices the land and keeps the Plains', async () => {
    const gameId = 'am26_unless_decline_' + primary;
    const g = await setup(gameId, 'Land', RETURN_PLAINS, [land('pl1', 'Plains')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, ['sacrifice']);
    expect(onBattlefield(g)).toEqual(['pl1']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['perm_src']);
    expect(ids(g.state.zones.p1.hand)).toEqual([]);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('an unpayable cost sacrifices it without a prompt', async () => {
    const gameId = 'am26_unless_unpayable_' + primary;
    const g = await setup(gameId, 'Land', RETURN_PLAINS, [land('fo1', 'Forest')]);
    socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    expect(queued(gameId)).toEqual([]);
    expect(onBattlefield(g)).toEqual(['fo1']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['perm_src']);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('a random discard is paid from hand', async () => {
    const gameId = 'am26_unless_discard_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Human Barbarian', 'sacrifice it unless you discard a card at random.', []);
    g.state.zones.p1.hand = [handCard('h1', 'Hand A', 'Instant'), handCard('h2', 'Hand B', 'Sorcery')];
    g.state.zones.p1.handCount = 2;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, ['pay_cost']);
    expect(onBattlefield(g)).toEqual(['perm_src']);
    expect(g.state.zones.p1.hand).toHaveLength(1);
    expect(g.state.zones.p1.graveyard).toHaveLength(1);
    expect([...ids(g.state.zones.p1.hand), ...ids(g.state.zones.p1.graveyard)].sort()).toEqual(['h1', 'h2']);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('sacrificing one of several lands asks which one', async () => {
    const gameId = 'am26_unless_saclands_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Cat Beast', 'sacrifice it unless you sacrifice a land.', [land('pl1', 'Plains'), land('fo1', 'Forest')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, ['pay_cost']);
    const pick = queued(gameId)[0];
    expect(pick?.unlessActionCostSelection, describeQueue(gameId)).toBe(true);
    expect((pick.options || []).map((o: any) => o.id).sort()).toEqual(['fo1', 'pl1']);
    await answer(handlers, gameId, ['fo1']);
    expect(onBattlefield(g)).toEqual(['perm_src', 'pl1']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['fo1']);
    expect(queued(gameId)).toEqual([]);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('"sacrifice this creature unless you pay {2}" keeps it when paid from untapped lands', async () => {
    const gameId = 'am26_unless_mana_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Beast', 'sacrifice this creature unless you pay {2}.', [land('pl1', 'Plains'), land('fo1', 'Forest')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    expect(queued(gameId)[0]?.type, describeQueue(gameId)).toBe('option_choice');
    await answer(handlers, gameId, ['pay']);
    expect(onBattlefield(g)).toEqual(['fo1', 'perm_src', 'pl1']);
    expect(g.state.battlefield.filter((p: any) => p.tapped).map((p: any) => p.id).sort()).toEqual(['fo1', 'pl1']);
    const pool = g.state.manaPool?.p1 || {};
    expect(Object.values(pool).reduce((sum: number, v: any) => sum + Number(v || 0), 0)).toBe(0);
    expect(ids(g.state.zones.p1.graveyard)).toEqual([]);
    expect(queued(gameId)).toEqual([]);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('War Elemental style condition reads opponent damage this turn', async () => {
    const text = 'sacrifice it unless an opponent was dealt damage this turn.';
    const missId = 'am26_unless_dmg_miss_' + primary;
    const miss = await setup(missId, 'Creature \u2014 Elemental', text, []);
    socketFor(missId);
    persistAndResolveTopOfStack(miss, missId);
    expect(onBattlefield(miss)).toEqual([]);
    expect(ids(miss.state.zones.p1.graveyard)).toEqual(['perm_src']);
    await resetGame(missId);

    const hitId = 'am26_unless_dmg_hit_' + primary;
    const hit = await setup(hitId, 'Creature \u2014 Elemental', text, []);
    hit.state.damageTakenThisTurnByPlayer = { p2: 3 };
    socketFor(hitId);
    persistAndResolveTopOfStack(hit, hitId);
    expect(onBattlefield(hit)).toEqual(['perm_src']);
    expect(ids(hit.state.zones.p1.graveyard)).toEqual([]);
    await resetGame(hitId);
  });
});
