import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// Hand-card choices get a real prompt instead of a move_zone choice gap: "exile a card from your
// hand face down", "target opponent puts a card from their hand on top of their library" (that
// opponent chooses), and "shuffle a card from your hand into your library".
// Live paths: activated abilities and an ETB trigger resolved from the stack, answered through
// submitResolutionResponse.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];
type Card = { id: string; name: string; type_line: string; zone: string };

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function pending(gameId: string, pid = 'p1'): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, pid as QueuePlayer) as unknown as any[];
}

function moveZoneGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => gap.stepKind === 'move_zone')
    .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
}

async function boot(gameId: string, sourceText: string, extraBattlefield: any[] = []) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = library.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))]]);
  state.battlefield = [{
    id: 'src_1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
    card: { id: 'src_card', name: 'Test Augur', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1', oracle_text: sourceText },
  }, ...extraBattlefield];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const { socket, handlers } = createSocket('p1', gameId);
  const io = createIo();
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

function libraryIds(game: any, state: any, pid: string): string[] {
  return (game.libraries?.get(pid) || state.zones[pid].library).map((card: any) => card.id);
}

describe('hand-card choices get a real prompt (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('"Exile a card from your hand face down" prompts and exiles the chosen card face down', async () => {
    const gameId = 'test_hand_choice_exile_face_down';
    const { game, state, handlers } = await boot(gameId, '{T}: Exile a card from your hand face down.');
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    const prompt = pending(gameId)[0];
    expect(prompt, 'expected the hand-card prompt').toBeTruthy();
    expect((prompt.options || []).map((o: any) => o.id).sort()).toEqual(['p1_hand_x', 'p1_hand_y']);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p1_hand_y'] });

    expect(state.zones.p1.hand.map((card: any) => card.id)).toEqual(['p1_hand_x']);
    const exiled = state.zones.p1.exile.find((card: any) => card.id === 'p1_hand_y');
    expect(exiled, 'chosen card exiled').toBeTruthy();
    expect(exiled.faceDown).toBe(true);
    expect(moveZoneGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"target opponent puts a card from their hand on top of their library" lets that opponent choose', async () => {
    const gameId = 'test_hand_choice_opponent_top';
    const effect = 'target opponent puts a card from their hand on top of their library.';
    const { game, state } = await boot(gameId, `When this creature enters, ${effect}`);
    state.zones.p2.hand = [
      { id: 'p2_hand_a', name: 'Opp A', type_line: 'Instant', zone: 'hand' },
      { id: 'p2_hand_b', name: 'Opp B', type_line: 'Instant', zone: 'hand' },
    ];
    state.zones.p2.handCount = 2;
    state.zones.p2.library = [{ id: 'p2_lib_a', name: 'Opp Lib', type_line: 'Instant', zone: 'library' }];
    state.zones.p2.libraryCount = 1;
    game.libraries.set('p2', state.zones.p2.library.map((c: any) => ({ ...c })));
    const opp = createSocket('p2', gameId);
    registerResolutionHandlers(createIo() as never, opp.socket as never);
    state.stack = [{
      id: 'trigger_rats_1', type: 'triggered_ability', controller: 'p1', source: 'src_1', permanentId: 'src_1',
      sourceName: 'Test Augur', description: effect, effect, triggerType: 'etb', mandatory: true,
      interveningIfSubjectPermanentId: 'src_1', targets: ['p2'],
    }];
    game.resolveTopOfStack();
    expect(pending(gameId, 'p1')).toEqual([]);
    const prompt = pending(gameId, 'p2')[0];
    expect(prompt, 'expected the opponent prompt').toBeTruthy();
    expect((prompt.options || []).map((o: any) => o.id).sort()).toEqual(['p2_hand_a', 'p2_hand_b']);

    await opp.handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p2_hand_b'] });

    expect(state.zones.p2.hand.map((card: any) => card.id)).toEqual(['p2_hand_a']);
    expect(libraryIds(game, state, 'p2')[0]).toBe('p2_hand_b');
    expect(state.zones.p1.hand).toHaveLength(2);
    expect(moveZoneGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"shuffle a card from your hand into your library" prompts and moves the chosen card into the library', async () => {
    const gameId = 'test_hand_choice_shuffle_into_library';
    const { game, state, handlers } = await boot(gameId, '{T}: Shuffle a card from your hand into your library.');
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    const prompt = pending(gameId)[0];
    expect(prompt, 'expected the hand-card prompt').toBeTruthy();

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p1_hand_x'] });

    expect(state.zones.p1.hand.map((card: any) => card.id)).toEqual(['p1_hand_y']);
    const ids = libraryIds(game, state, 'p1');
    expect(ids).toHaveLength(5);
    expect(ids).toContain('p1_hand_x');
    expect(moveZoneGaps(state)).toEqual([]);
    await resetGame(gameId);
  });
});
