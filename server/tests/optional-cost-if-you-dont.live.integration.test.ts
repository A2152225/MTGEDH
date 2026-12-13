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

// "You may <cost>. If you don't, <effect>" (Lim-Dul's Paladin discards, Yawgmoth Demon sacrifices an artifact,
// a Karoo-style "you may return an untapped Plains ... If you don't, sacrifice it") resolved through the live stack
// and resolution socket path in both Oracle IR modes: a payable cost opens the pay-or-decline OPTION_CHOICE, paying
// moves the chosen objects and skips the "if you don't" effect, declining runs that effect (sacrifice, draw, damage),
// an unpayable cost runs it without a prompt, and the AI pays an affordable cost.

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

const KAROO = "you may return an untapped Plains you control to its owner's hand. If you don't, sacrifice it.";
const PALADIN = "you may discard a card. If you don't, sacrifice this creature and draw a card.";
const DEMON = "you may sacrifice an artifact. If you don't, tap this creature and it deals 2 damage to you.";
const artifact = (id: string) => ({ id, controller: 'p1', owner: 'p1', tapped: false, counters: {}, card: { id, name: 'Trinket', type_line: 'Artifact', mana_cost: '{1}', cmc: 1, oracle_text: '' } });
const declineId = (step: any) => String((step?.options || [])[1]?.id || '');

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)("you may <cost>. If you don't, <effect> (%s)", (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(io);
  });

  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('paying the return cost keeps the land', async () => {
    const gameId = 'am28_karoo_pay_' + primary;
    const g = await setup(gameId, 'Land', KAROO, [land('pl1', 'Plains')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    const prompt = queued(gameId)[0];
    expect(prompt?.unlessActionCostChoice, describeQueue(gameId)).toBe(true);
    expect(chooseAIOptionSelectionsForStep(g, 'p1' as any, prompt).selections).toEqual(['pay_cost']);
    await answer(handlers, gameId, ['pay_cost']);
    expect(onBattlefield(g)).toEqual(['perm_src']);
    expect(ids(g.state.zones.p1.hand)).toEqual(['pl1']);
    expect(queued(gameId)).toEqual([]);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('declining sacrifices the land', async () => {
    const gameId = 'am28_karoo_decline_' + primary;
    const g = await setup(gameId, 'Land', KAROO, [land('pl1', 'Plains')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, [declineId(queued(gameId)[0])]);
    expect(onBattlefield(g)).toEqual(['pl1']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['perm_src']);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('an unpayable cost runs the effect without a prompt', async () => {
    const gameId = 'am28_karoo_unpayable_' + primary;
    const g = await setup(gameId, 'Land', KAROO, [land('fo1', 'Forest')]);
    socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    expect(queued(gameId)).toEqual([]);
    expect(onBattlefield(g)).toEqual(['fo1']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['perm_src']);
    await resetGame(gameId);
  });

  it('paying the discard skips the sacrifice and the draw', async () => {
    const gameId = 'am28_paladin_pay_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Human Knight', PALADIN, []);
    g.state.zones.p1.hand = [handCard('h1', 'Hand A', 'Instant')];
    g.state.zones.p1.handCount = 1;
    g.state.zones.p1.library = [handCard('lib1', 'Top Card', 'Sorcery')];
    g.state.zones.p1.libraryCount = 1;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, ['pay_cost']);
    expect(onBattlefield(g)).toEqual(['perm_src']);
    expect(ids(g.state.zones.p1.hand)).toEqual([]);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['h1']);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('declining the discard sacrifices it and draws a card', async () => {
    const gameId = 'am28_paladin_decline_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Human Knight', PALADIN, []);
    g.state.zones.p1.hand = [handCard('h1', 'Hand A', 'Instant')];
    g.state.zones.p1.handCount = 1;
    g.state.zones.p1.library = [handCard('lib1', 'Top Card', 'Sorcery')];
    g.state.zones.p1.libraryCount = 1;
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, [declineId(queued(gameId)[0])]);
    expect(onBattlefield(g)).toEqual([]);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['perm_src']);
    expect(ids(g.state.zones.p1.hand)).toEqual(['h1', 'lib1']);
    expect(queued(gameId)).toEqual([]);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('declining the artifact sacrifice runs the damage effect', async () => {
    const gameId = 'am28_demon_decline_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Demon', DEMON, [artifact('art1')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, [declineId(queued(gameId)[0])]);
    expect(onBattlefield(g)).toEqual(['art1', 'perm_src']);
    expect(g.state.life.p1).toBe(38);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });

  it('paying the artifact sacrifice avoids the damage', async () => {
    const gameId = 'am28_demon_pay_' + primary;
    const g = await setup(gameId, 'Creature \u2014 Demon', DEMON, [artifact('art1')]);
    const handlers = socketFor(gameId);
    persistAndResolveTopOfStack(g, gameId);
    await answer(handlers, gameId, ['pay_cost']);
    expect(onBattlefield(g)).toEqual(['perm_src']);
    expect(ids(g.state.zones.p1.graveyard)).toEqual(['art1']);
    expect(g.state.life.p1).toBe(40);
    expectResolvedTrigger(g);
    await resetGame(gameId);
  });
});
