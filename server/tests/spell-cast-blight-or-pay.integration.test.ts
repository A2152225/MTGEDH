/**
 * Blight as a cast-time additional cost: "blight N or pay {X}" charges the {X} in the cast's total
 * cost (CR 601.2f), and for a spell with targets the targets are chosen and locked before the blight
 * choice and the -1/-1 counters (CR 601.2c then 601.2h). Cancelling the mana payment removes the
 * counters, and a reload after the blight keeps them and the pending payment.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

const gameId = 'test_spell_cast_blight_or_pay';
const playerId = 'p1';
const opponentId = 'p2';
const replayGameId = gameId + '_replay';

const creature = (id: string, controller: string, name: string) => ({
  id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
  card: { id: `${id}_card`, name, type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
});
const zones = (hand: any[] = []) => ({
  hand: hand.map((c) => ({ ...c, zone: 'hand' })), handCount: hand.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0,
  library: [{ id: 'lib1', name: 'Library One' }, { id: 'lib2', name: 'Library Two' }], libraryCount: 2,
});
const pool = (mana: Record<string, number> = {}) => ({ white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0, ...mana });

function seedState(s: any, hand: any[], mana: Record<string, number>, extra?: (s: any) => void) {
  s.players = [{ id: playerId, name: 'P1', spectator: false, life: 40 }, { id: opponentId, name: 'P2', spectator: false, life: 40 }];
  s.startingLife = 40;
  s.life = { [playerId]: 40, [opponentId]: 40 };
  s.phase = 'precombatMain';
  s.step = 'MAIN1';
  s.turnPlayer = playerId;
  s.activePlayer = playerId;
  s.priority = playerId;
  s.stack = [];
  s.manaPool = { [playerId]: pool(mana), [opponentId]: pool() };
  s.battlefield = [creature('bear', playerId, 'Bear'), creature('elf', playerId, 'Elf'), creature('giant', opponentId, 'Giant')];
  s.zones = { [playerId]: zones(hand), [opponentId]: zones() };
  extra?.(s);
}

async function resetGames() {
  for (const id of [gameId, replayGameId]) {
    ResolutionQueueManager.removeQueue(id);
    games.delete(id as any);
  }
  await deleteGame(gameId);
}

function setupLive(hand: any[], mana: Record<string, number>, extra?: (s: any) => void) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, playerId);
  const game: any = ensureGame(gameId);
  seedState(game.state, hand, mana, extra);
  const emitted: Array<{ event: string; payload: any }> = [];
  const push = (event: string, payload: any) => emitted.push({ event, payload });
  const handlers: Record<string, Function> = {};
  const socket: any = {
    id: playerId + '_socket',
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: push,
    to: () => ({ emit: push }),
  };
  const io: any = { to: () => ({ emit: push }), emit: push, sockets: { sockets: new Map([[socket.id, socket]]) } };
  registerResolutionHandlers(io, socket);
  registerGameActions(io, socket);
  return { game, handlers, emitted, eventStart: getEvents(gameId).length };
}

function replayInto(startIndex: number, hand: any[], mana: Record<string, number>, extra?: (s: any) => void) {
  const events = getEvents(gameId).slice(startIndex).map((event: any) => (event?.payload && typeof event.payload === 'object'
    ? { type: event.type, ...(event.payload as Record<string, unknown>) }
    : { type: event.type }));
  ResolutionQueueManager.removeQueue(replayGameId);
  const replayGame = createInitialGameState(replayGameId) as any;
  seedState(replayGame.state, hand, mana, extra);
  replayGame.replay(events);
  return replayGame.state as any;
}

const pending = (id: string = gameId) => ResolutionQueueManager.getQueue(id).steps.filter((step: any) => step.status === 'pending') as any[];
const answer = (handlers: any, step: any, selections: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections });
const cancel = (handlers: any, step: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: [], cancelled: true });
const errors = (emitted: any[]) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
const handIds = (s: any) => s.zones[playerId].hand.map((c: any) => c.id).sort();
const perm = (s: any, id: string) => s.battlefield.find((p: any) => p.id === id);

const BLIGHT_DRAW = { id: 'bdraw', name: 'Blight Draw', mana_cost: '{U}', type_line: 'Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, blight 1 or pay {3}.\nDraw two cards.' };
const BLIGHT_KILL = { id: 'bkill', name: 'Blight Kill', mana_cost: '{B}', type_line: 'Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, blight 1 or pay {3}.\nDestroy target creature.' };
const minusCounters = (s: any, id: string) => Number(perm(s, id)?.counters?.['-1/-1'] || 0);

async function castBlightKillToChoice(handlers: any, game: any) {
  await handlers.requestCastSpell({ gameId, cardId: 'bkill' });
  const targetStep = pending()[0];
  expect(targetStep?.type).toBe('target_selection');
  expect(targetStep?.keywordBlight).not.toBe(true);
  expect(targetStep?.spellAdditionalCostBlightOrPay).not.toBe(true);
  await answer(handlers, targetStep, ['giant']);
  const choice = pending()[0];
  expect(choice?.spellAdditionalCostBlightOrPay).toBe(true);
  expect(choice?.spellCostsAfterTargets).toBe(true);
  expect(choice?.lockedSpellTargets).toEqual(['giant']);
  expect(minusCounters(game.state, 'elf')).toBe(0);
  return choice;
}

describe('blight additional cost: or-pay tax and targets first', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { await resetGames(); });
  afterEach(async () => { await resetGames(); });

  it('no-target "blight 1 or pay {3}": paying {3} charges it with the spell', async () => {
    const { game, handlers, emitted } = setupLive([BLIGHT_DRAW], { blue: 1, colorless: 3 });
    await handlers.requestCastSpell({ gameId, cardId: 'bdraw' });
    const choice = pending()[0];
    expect(choice?.spellAdditionalCostBlightOrPay).toBe(true);
    await answer(handlers, choice, ['pay_mana_cost']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(paymentStep?.manaCost).toBe('{U}{3}');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack.map((item: any) => item.card?.id)).toEqual(['bdraw']);
    expect(game.state.manaPool[playerId]).toEqual(pool());
  });

  it('targeted spell: the target is locked before the blight choice, and paying {3} charges it', async () => {
    const { game, handlers, emitted } = setupLive([BLIGHT_KILL], { black: 1, colorless: 3 });
    const choice = await castBlightKillToChoice(handlers, game);
    await answer(handlers, choice, ['pay_mana_cost']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(String(paymentStep?.manaCost || '').replace(/[{}]/g, '').split('').sort().join('')).toBe('3B');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect([...game.state.stack[0].targets]).toEqual(['giant']);
    expect(game.state.manaPool[playerId]).toEqual(pool());
    expect(minusCounters(game.state, 'elf')).toBe(0);
  });

  it('targeted spell: the blight counters go on after the target is locked, then mana', async () => {
    const { game, handlers, emitted } = setupLive([BLIGHT_KILL], { black: 1 });
    const choice = await castBlightKillToChoice(handlers, game);
    await answer(handlers, choice, ['blight_cost']);
    const blightStep = pending()[0];
    expect(blightStep?.keywordBlight).toBe(true);
    expect(blightStep?.spellCostsAfterTargets).toBe(true);
    expect(blightStep?.lockedSpellTargets).toEqual(['giant']);
    await answer(handlers, blightStep, ['elf']);
    expect(minusCounters(game.state, 'elf')).toBe(1);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    expect(paymentStep?.manaCost).toBe('{B}');
    await answer(handlers, paymentStep, { payment: [] });
    expect(errors(emitted)).toEqual([]);
    expect(game.state.stack).toHaveLength(1);
    expect([...game.state.stack[0].targets]).toEqual(['giant']);
    expect(minusCounters(game.state, 'elf')).toBe(1);
  });

  it('cancelling mana payment after blighting removes the counters', async () => {
    const { game, handlers } = setupLive([BLIGHT_KILL], { black: 1 });
    const choice = await castBlightKillToChoice(handlers, game);
    await answer(handlers, choice, ['blight_cost']);
    await answer(handlers, pending()[0], ['elf']);
    expect(minusCounters(game.state, 'elf')).toBe(1);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await cancel(handlers, paymentStep);
    expect(minusCounters(game.state, 'elf')).toBe(0);
    expect(pending()).toEqual([]);
    expect(game.state.stack).toHaveLength(0);
    const card = game.state.zones[playerId].hand.find((c: any) => c.id === 'bkill');
    expect(card).toBeTruthy();
    expect(card.additionalCostPaid ?? null).toBeNull();
    expect(card.additionalCostRollback ?? null).toBeNull();
    expect(card.lockedSpellTargets ?? null).toBeNull();
  });

  it('cancelling the blight choice cancels the cast with nothing paid', async () => {
    const { game, handlers } = setupLive([BLIGHT_KILL], { black: 1 });
    const choice = await castBlightKillToChoice(handlers, game);
    await cancel(handlers, choice);
    expect(pending()).toEqual([]);
    expect(game.state.stack).toHaveLength(0);
    expect(handIds(game.state)).toEqual(['bkill']);
    expect(minusCounters(game.state, 'elf')).toBe(0);
    expect(game.state.zones[playerId].hand[0].lockedSpellTargets ?? null).toBeNull();
  });

  it('a reload after blighting keeps the counters and the pending payment', async () => {
    const { game, handlers, eventStart } = setupLive([BLIGHT_KILL], { black: 1 });
    const choice = await castBlightKillToChoice(handlers, game);
    await answer(handlers, choice, ['blight_cost']);
    await answer(handlers, pending()[0], ['elf']);
    expect(pending()[0]?.type).toBe('mana_payment_choice');

    const rs = replayInto(eventStart, [BLIGHT_KILL], { black: 1 });
    expect(minusCounters(rs, 'elf')).toBe(1);
    const replayed = pending(replayGameId);
    expect(replayed.map((step: any) => step.type)).toEqual(['mana_payment_choice']);
    expect(JSON.stringify(replayed[0])).toContain('giant');
    const card = rs.zones[playerId].hand.find((c: any) => c.id === 'bkill');
    expect(card.additionalCostMethod).toBe('blight');
    expect(card.lockedSpellTargets ?? null).toBeNull();
  });
});
