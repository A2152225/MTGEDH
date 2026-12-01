/**
 * Replay for CR 601.2c / 601.2h targets-first casts: the locked targets, the queued additional-cost
 * step, a completed cast, and a cancelled cost step all replay to the live state.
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

const gameId = 'test_spell_targets_first_replay';
const replayGameId = gameId + '_replay';
const playerId = 'p1';
const opponentId = 'p2';

const BONE_SPLINTERS = { id: 'bs', name: 'Bone Splinters', mana_cost: '{B}', type_line: 'Sorcery', cmc: 1, oracle_text: 'As an additional cost to cast this spell, sacrifice a creature.\nDestroy target creature.' };
const THUD = { id: 'thud', name: 'Thud', mana_cost: '{R}', type_line: 'Sorcery', cmc: 1, oracle_text: "As an additional cost to cast this spell, sacrifice a creature.\nThud deals damage equal to the sacrificed creature's power to any target." };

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

describe('targets-first spell casts replay (CR 601.2c / 601.2h)', () => {
  beforeAll(async () => { await initDb(); });
  beforeEach(async () => { await resetGames(); });
  afterEach(async () => { await resetGames(); });

  it('locked targets and the queued sacrifice step replay without a second target prompt', async () => {
    const { handlers, eventStart } = setupLive([THUD]);
    await handlers.requestCastSpell({ gameId, cardId: 'thud' });
    await answer(handlers, pending(gameId)[0], ['bear']);
    const liveCost = pending(gameId)[0];
    expect(liveCost?.type).toBe('additional_cost_payment');

    const rs = replayInto(eventStart, [THUD]);
    const replayed = pending(replayGameId);
    expect(replayed.map((step) => step.type)).toEqual(['additional_cost_payment']);
    expect(replayed[0].id).toBe(liveCost.id);
    expect(replayed[0].lockedSpellTargets).toEqual(['bear']);
    // CR 601.2h: a cost may be paid with an object the spell targets (it just fizzles later, CR 608.2b).
    expect(replayed[0].availableTargets.map((t: any) => t.id)).toContain('bear');
    const card = rs.zones[playerId].hand.find((c: any) => c.id === 'thud');
    expect(card?.lockedSpellTargets).toEqual(['bear']);
  });

  it('a finished Bone Splinters cast replays to the same stack and battlefield', async () => {
    const { game, handlers, eventStart } = setupLive([BONE_SPLINTERS]);
    await handlers.requestCastSpell({ gameId, cardId: 'bs' });
    await answer(handlers, pending(gameId)[0], ['giant']);
    await answer(handlers, pending(gameId)[0], ['bear']);
    await answer(handlers, pending(gameId)[0], { payment: [] });
    expect(game.state.stack).toHaveLength(1);

    const rs = replayInto(eventStart, [BONE_SPLINTERS]);
    expect(pending(replayGameId)).toEqual([]);
    expect(rs.stack.map((item: any) => item.card?.id)).toEqual(['bs']);
    expect(Array.from(rs.stack[0].targets)).toEqual(['giant']);
    expect(rs.battlefield.map((p: any) => p.id)).toEqual(game.state.battlefield.map((p: any) => p.id));
    expect(rs.zones[playerId].graveyard.map((c: any) => c.id)).toEqual(game.state.zones[playerId].graveyard.map((c: any) => c.id));
  });

  it('a cancelled sacrifice step replays clean: card in hand, unlocked, nothing paid', async () => {
    for (const path of ['submitResolutionResponse', 'cancelResolutionStep']) {
      await resetGames();
      const { handlers, eventStart } = setupLive([BONE_SPLINTERS]);
      await handlers.requestCastSpell({ gameId, cardId: 'bs' });
      await answer(handlers, pending(gameId)[0], ['giant']);
      const costStep = pending(gameId)[0];
      expect(costStep?.type).toBe('additional_cost_payment');
      if (path === 'cancelResolutionStep') await handlers.cancelResolutionStep({ gameId, stepId: costStep.id });
      else await handlers.submitResolutionResponse({ gameId, stepId: costStep.id, selections: [], cancelled: true });
      expect(pending(gameId)).toEqual([]);

      const rs = replayInto(eventStart, [BONE_SPLINTERS]);
      expect(pending(replayGameId)).toEqual([]);
      const card = rs.zones[playerId].hand.find((c: any) => c.id === 'bs');
      expect(card).toBeTruthy();
      expect(card.lockedSpellTargets ?? null).toBeNull();
      expect(Object.values(rs.pendingSpellCasts || {}).filter((entry: any) => entry?.cardId === 'bs')).toEqual([]);
      expect(rs.battlefield.map((p: any) => p.id)).toEqual(['bear', 'elf', 'giant']);
      expect(rs.stack || []).toHaveLength(0);
    }
  });
});
