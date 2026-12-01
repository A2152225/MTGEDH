/**
 * Replay for round 10 casting fixes: an additional cost undone by cancelling mana payment
 * (CR 601.2 / 728) replays to the live state, and a cast from exile reloaded between its targets and
 * its additional cost keeps the locked targets on the exiled card.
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

const gameId = 'test_spell_cast_rollback_replay';
const replayGameId = gameId + '_replay';
const playerId = 'p1';
const opponentId = 'p2';

const LIGHTNING_AXE = { id: 'axe', name: 'Lightning Axe', mana_cost: '{R}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, discard a card or pay {5}.\nLightning Axe deals 5 damage to target creature.' };
const LIFE_SPELL = { id: 'toll', name: 'Bloody Toll', mana_cost: '{B}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, pay 3 life.\nDestroy target creature.' };
const CREATURE_CARD = { id: 'ogre', name: 'Hand Ogre', mana_cost: '{2}{R}', type_line: 'Creature — Ogre', cmc: 3, power: '3', toughness: '3', oracle_text: '' };
const EXILED_BOLT = { id: 'xbolt', name: 'Exiled Bolt', mana_cost: '{R}', type_line: 'Instant', cmc: 1, oracle_text: 'As an additional cost to cast this spell, sacrifice a creature.\nExiled Bolt deals 3 damage to any target.', canBePlayedBy: 'p1', playableUntilTurn: 99 };
const creature = (id: string, controller: string, name: string) => ({
  id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {},
  card: { id: `${id}_card`, name, type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
});
const zones = (hand: any[] = []) => ({ hand: hand.map((c) => ({ ...c, zone: 'hand' })), handCount: hand.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 });

function seedState(s: any, hand: any[]) {
  s.players = [{ id: playerId, name: 'P1', spectator: false, life: 40 }, { id: opponentId, name: 'P2', spectator: false, life: 40 }];
  s.startingLife = 40;
  s.life = { [playerId]: 40, [opponentId]: 40 };
  s.phase = 'precombatMain';
  s.step = 'MAIN1';
  s.turnPlayer = playerId;
  s.activePlayer = playerId;
  s.priority = playerId;
  s.stack = [];
  s.manaPool = {
    [playerId]: { white: 0, blue: 0, black: 1, red: 1, green: 0, colorless: 0 },
    [opponentId]: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
  };
  s.battlefield = [creature('bear', playerId, 'Bear'), creature('elf', playerId, 'Elf'), creature('giant', opponentId, 'Giant')];
  s.zones = { [playerId]: zones(hand), [opponentId]: zones() };
}

async function resetGames() {
  for (const id of [gameId, replayGameId]) {
    ResolutionQueueManager.removeQueue(id);
    games.delete(id as any);
  }
  await deleteGame(gameId);
}

function setupLive(hand: any[]) {
  createGameIfNotExists(gameId, 'commander', 40, undefined, playerId);
  const game: any = ensureGame(gameId);
  seedState(game.state, hand);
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

function replayInto(startIndex: number, hand: any[]) {
  const events = getEvents(gameId).slice(startIndex).map((event: any) => (event?.payload && typeof event.payload === 'object'
    ? { type: event.type, ...(event.payload as Record<string, unknown>) }
    : { type: event.type }));
  ResolutionQueueManager.removeQueue(replayGameId);
  const replayGame = createInitialGameState(replayGameId) as any;
  seedState(replayGame.state, hand);
  replayGame.replay(events);
  return replayGame.state as any;
}

const pending = (id: string) => ResolutionQueueManager.getQueue(id).steps.filter((step: any) => step.status === 'pending') as any[];
const answer = (handlers: any, step: any, selections: any) => handlers.submitResolutionResponse({ gameId, stepId: step.id, selections });

describe('additional-cost rollback and mid-cast reload replay', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { await resetGames(); });
  afterEach(async () => { await resetGames(); });

  it('a discard undone by cancelling mana payment replays with the card back in hand', async () => {
    const { game, handlers, eventStart } = setupLive([LIGHTNING_AXE, CREATURE_CARD]);
    await handlers.requestCastSpell({ gameId, cardId: 'axe' });
    await answer(handlers, pending(gameId)[0], ['giant']);
    await answer(handlers, pending(gameId)[0], ['pay_additional_cost']);
    await answer(handlers, pending(gameId)[0], ['ogre']);
    const paymentStep = pending(gameId)[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await handlers.submitResolutionResponse({ gameId, stepId: paymentStep.id, selections: [], cancelled: true });
    expect(game.state.zones[playerId].hand.map((c: any) => c.id).sort()).toEqual(['axe', 'ogre']);

    const rs = replayInto(eventStart, [LIGHTNING_AXE, CREATURE_CARD]);
    expect(pending(replayGameId)).toEqual([]);
    expect(rs.zones[playerId].hand.map((c: any) => c.id).sort()).toEqual(['axe', 'ogre']);
    expect(rs.zones[playerId].graveyard).toHaveLength(0);
    const axe = rs.zones[playerId].hand.find((c: any) => c.id === 'axe');
    expect(axe.additionalCostPaid ?? null).toBeNull();
    expect(axe.additionalCostRollback ?? null).toBeNull();
    expect(axe.lockedSpellTargets ?? null).toBeNull();
  });

  it('life refunded by cancelling mana payment replays to the same life total', async () => {
    const { game, handlers, eventStart } = setupLive([LIFE_SPELL]);
    await handlers.requestCastSpell({ gameId, cardId: 'toll' });
    await answer(handlers, pending(gameId)[0], ['giant']);
    const paymentStep = pending(gameId)[0];
    expect(paymentStep?.type).toBe('mana_payment_choice');
    await handlers.submitResolutionResponse({ gameId, stepId: paymentStep.id, selections: [], cancelled: true });
    expect(game.state.life[playerId]).toBe(40);

    const rs = replayInto(eventStart, [LIFE_SPELL]);
    expect(rs.life[playerId]).toBe(40);
    expect(rs.zones[playerId].hand.map((c: any) => c.id)).toEqual(['toll']);
  });

  it('a cast from exile reloaded mid-cast keeps its locked targets on the exiled card', async () => {
    const seedExile = (s: any) => {
      s.zones[playerId].hand = [];
      s.zones[playerId].handCount = 0;
      s.zones[playerId].exile = [{ ...EXILED_BOLT, zone: 'exile' }];
      s.zones[playerId].exileCount = 1;
    };
    const { game, handlers, emitted, eventStart } = setupLive([]);
    seedExile(game.state);
    await handlers.requestCastSpell({ gameId, cardId: 'xbolt', fromZone: 'exile' });
    expect(emitted.filter((e) => e.event === 'error').map((e) => e.payload)).toEqual([]);
    const targetStep = pending(gameId)[0];
    expect(targetStep?.type).toBe('target_selection');
    await answer(handlers, targetStep, ['giant']);
    const liveCost = pending(gameId)[0];
    expect(liveCost?.type).toBe('additional_cost_payment');
    expect(game.state.zones[playerId].exile[0].lockedSpellTargets).toEqual(['giant']);

    const events = getEvents(gameId).slice(eventStart).map((event: any) => (event?.payload && typeof event.payload === 'object'
      ? { type: event.type, ...(event.payload as Record<string, unknown>) }
      : { type: event.type }));
    ResolutionQueueManager.removeQueue(replayGameId);
    const replayGame = createInitialGameState(replayGameId) as any;
    seedState(replayGame.state, []);
    seedExile(replayGame.state);
    replayGame.replay(events);
    const rs = replayGame.state as any;

    const replayed = pending(replayGameId);
    expect(replayed.map((step) => step.type)).toEqual(['additional_cost_payment']);
    expect(replayed[0].lockedSpellTargets).toEqual(['giant']);
    expect(rs.zones[playerId].exile[0]?.lockedSpellTargets).toEqual(['giant']);
  });
});
