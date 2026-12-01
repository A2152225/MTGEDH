/**
 * The stack-push abort when the cast's timing is lost (CR 601.2 / 728): the additional cost already
 * paid is undone (the discarded card goes back to hand) and the per-cast flags are cleared, the same
 * way as a cancelled mana payment. The timing check is forced to fail only inside the stack push.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const forced = vi.hoisted(() => ({ timingLost: false }));
vi.mock('../src/socket/game-actions-handlers/gameActionsSpellCastLock.js', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    canCompleteSpellCastAtCurrentTiming: (...args: any[]) => {
      if (forced.timingLost && String(new Error().stack || '').includes('tryPushCastSpellFromHandToStack')) return false;
      return actual.canCompleteSpellCastAtCurrentTiming(...args);
    },
  };
});

import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

const gameId = 'test_spell_cast_stack_push_abort_rollback';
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

const LIGHTNING_AXE = { id: 'axe', name: 'Lightning Axe', mana_cost: '{R}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a card or pay {5}.\nLightning Axe deals 5 damage to target creature.' };
const CREATURE_CARD = { id: 'ogre', name: 'Hand Ogre', mana_cost: '{2}{R}', type_line: 'Creature — Ogre', cmc: 3, power: '3', toughness: '3', oracle_text: '' };

describe('stack-push abort undoes the paid additional cost', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { forced.timingLost = false; await resetGames(); });
  afterEach(async () => { forced.timingLost = false; await resetGames(); });

  it('cast timing lost at the stack push: the discarded card returns to hand', async () => {
    const { game, handlers, emitted, eventStart } = setupLive([LIGHTNING_AXE, CREATURE_CARD], { red: 1 });
    await handlers.requestCastSpell({ gameId, cardId: 'axe' });
    await answer(handlers, pending()[0], ['giant']);
    await answer(handlers, pending()[0], ['pay_additional_cost']);
    await answer(handlers, pending()[0], ['ogre']);
    expect(game.state.zones[playerId].graveyard.map((c: any) => c.id)).toEqual(['ogre']);
    const paymentStep = pending()[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');

    forced.timingLost = true;
    await answer(handlers, paymentStep, { payment: [] });
    forced.timingLost = false;

    expect(errors(emitted).map((e: any) => e.code)).toContain('CAST_TIMING_LOST');
    expect(game.state.stack).toHaveLength(0);
    expect(handIds(game.state)).toEqual(['axe', 'ogre']);
    expect(game.state.zones[playerId].graveyard).toHaveLength(0);
    const axe = game.state.zones[playerId].hand.find((c: any) => c.id === 'axe');
    expect(axe.additionalCostPaid ?? null).toBeNull();
    expect(axe.additionalCostRollback ?? null).toBeNull();
    expect(axe.lockedSpellTargets ?? null).toBeNull();

    const rs = replayInto(eventStart, [LIGHTNING_AXE, CREATURE_CARD], { red: 1 });
    expect(handIds(rs)).toEqual(['axe', 'ogre']);
    expect(rs.zones[playerId].graveyard).toHaveLength(0);
    expect(rs.zones[playerId].hand.find((c: any) => c.id === 'axe').additionalCostPaid ?? null).toBeNull();
  });
});
