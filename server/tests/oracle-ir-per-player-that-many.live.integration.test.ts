import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// "Each player ..., then draws that many cards": "that many" is counted per player (each player
// draws as many as they themselves discarded, shuffled or exiled), not the table total.
// Live path: an activated ability resolved from the stack.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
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

function thatManyGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => /that many/i.test(String(gap.raw || '')))
    .map((gap: any) => `${gap.stepKind}|${gap.reasonCode}`);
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

function seedOpponent(state: any, game: any) {
  const hand: Card[] = [{ id: 'p2_hand_z', name: 'Hand z', type_line: 'Sorcery', zone: 'hand' }];
  const library: Card[] = ['a', 'b', 'c'].map((s) => ({ id: `p2_lib_${s}`, name: `Opp Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones.p2 = { hand, handCount: 1, library: library.map((c) => ({ ...c })), libraryCount: 3, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 };
  state.players[1].library = library.map((c) => ({ ...c }));
  game.libraries.set('p2', library.map((c) => ({ ...c })));
}

function libraryCardsInHand(state: any, pid: string): number {
  return state.zones[pid].hand.filter((card: any) => String(card.id).startsWith(`${pid}_lib_`)).length;
}

describe('"each player ..., then draws that many cards" counts per player (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('"Each player discards their hand, then draws that many cards" refills each hand to its own size', async () => {
    const gameId = 'test_per_player_that_many_discard_hand';
    const { game, state, handlers } = await boot(gameId, '{T}: Each player discards their hand, then draws that many cards.');
    seedOpponent(state, game);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();

    expect(state.zones.p1.graveyard.map((card: any) => card.id).sort()).toEqual(['p1_hand_x', 'p1_hand_y']);
    expect(state.zones.p2.graveyard.map((card: any) => card.id)).toEqual(['p2_hand_z']);
    expect(state.zones.p1.hand).toHaveLength(2);
    expect(libraryCardsInHand(state, 'p1')).toBe(2);
    expect(state.zones.p2.hand).toHaveLength(1);
    expect(libraryCardsInHand(state, 'p2')).toBe(1);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"Each player shuffles the cards from their hand into their library, then draws that many cards" draws per player', async () => {
    const gameId = 'test_per_player_that_many_shuffle_hand';
    const { game, state, handlers } = await boot(
      gameId,
      '{T}: Each player shuffles the cards from their hand into their library, then draws that many cards.',
    );
    seedOpponent(state, game);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();

    for (const [pid, handSize, librarySize] of [['p1', 2, 4], ['p2', 1, 3]] as const) {
      const handIds = state.zones[pid].hand.map((card: any) => card.id);
      const libraryIds = (game.libraries?.get(pid) || state.zones[pid].library).map((card: any) => card.id);
      expect(handIds, `${pid} hand`).toHaveLength(handSize);
      expect(libraryIds, `${pid} library`).toHaveLength(librarySize);
      expect(handIds.filter((id: string) => libraryIds.includes(id))).toEqual([]);
    }
    expect(state.stack.length).toBe(0);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"Target player exiles all cards from their hand face down, then draws that many cards" refills that player only', async () => {
    const gameId = 'test_per_player_that_many_exile_hand';
    const { game, state, handlers } = await boot(
      gameId,
      '{T}: Target player exiles all cards from their hand face down, then draws that many cards.',
    );
    seedOpponent(state, game);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    const prompt = (ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as never) as unknown as any[])[0];
    if (prompt) {
      await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p2'] });
    }
    game.resolveTopOfStack();

    expect(state.zones.p2.exile.map((card: any) => card.id)).toEqual(['p2_hand_z']);
    expect(state.zones.p2.hand).toHaveLength(1);
    expect(libraryCardsInHand(state, 'p2')).toBe(1);
    expect(state.zones.p1.hand.map((card: any) => card.id).sort()).toEqual(['p1_hand_x', 'p1_hand_y']);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"Each player exiles all cards from their hand, then draws that many cards" draws per player', async () => {
    const gameId = 'test_per_player_that_many_each_exile_hand';
    const { game, state, handlers } = await boot(
      gameId,
      '{T}: Each player exiles all cards from their hand, then draws that many cards.',
    );
    seedOpponent(state, game);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();

    expect(state.zones.p1.exile).toHaveLength(2);
    expect(state.zones.p2.exile).toHaveLength(1);
    expect(libraryCardsInHand(state, 'p1')).toBe(2);
    expect(libraryCardsInHand(state, 'p2')).toBe(1);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });
});
