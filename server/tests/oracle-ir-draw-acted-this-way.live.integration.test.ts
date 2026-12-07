import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// Draw counts that depend on what an earlier step of the same spell did (no draw unknown_amount gap):
// "Exile all the cards from your hand, then draw that many cards" (Hex Magic), "Draw a card for each
// card returned to your hand this way" (Paradoxical Outcome), and "where X is the number of counters on
// that creature" read from the destroyed creature's last-known state (Parting Thoughts).
// Live path: the spell resolves from the stack through the server.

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

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function handIds(game: any): string[] {
  return game.state.zones.p1.hand.map((card: any) => card.id);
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

function castSpell(game: any, text: string, targets: string[]) {
  game.state.battlefield = game.state.battlefield.filter((perm: any) => perm.id !== 'src_1');
  game.state.stack = [{
    id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets,
    card: { id: 'spell_card', name: 'Test Spell', type_line: 'Sorcery', oracle_text: text },
  }];
  game.resolveTopOfStack();
}

function typed(id: string, controller: string, typeLine: string, counters: Record<string, number> = {}) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters,
    card: { id: `${id}_card`, name: `Perm ${id}`, type_line: typeLine, power: '2', toughness: '2', oracle_text: '' },
  };
}

describe('draw counts from what this spell did (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('"Exile all the cards from your hand, then draw that many cards"', async () => {
    const gameId = 'test_draw_that_many_after_hand_exile';
    const { game } = await boot(gameId, '');
    castSpell(game, 'Exile all the cards from your hand, then draw that many cards.', []);
    expect(gaps(game.state)).toEqual([]);
    expect(game.state.zones.p1.exile.map((card: any) => card.id).sort()).toEqual(['p1_hand_x', 'p1_hand_y']);
    expect(handIds(game)).toEqual(['p1_lib_a', 'p1_lib_b']);
    await resetGame(gameId);
  });

  it('"Draw a card for each card returned to your hand this way" counts the returned permanents', async () => {
    const gameId = 'test_draw_for_each_returned_this_way';
    const { game } = await boot(gameId, '', [typed('art_a', 'p1', 'Artifact'), typed('art_b', 'p1', 'Artifact'), typed('art_c', 'p1', 'Artifact')]);
    castSpell(game, "Return any number of target nonland, nontoken permanents you control to their owners' hands. Draw a card for each card returned to your hand this way.", ['art_a', 'art_b']);
    expect(gaps(game.state)).toEqual([]);
    expect(game.state.battlefield.map((perm: any) => perm.id)).toEqual(['art_c']);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'art_a_card', 'art_b_card', 'p1_lib_a', 'p1_lib_b']);
    await resetGame(gameId);
  });

  it('"where X is the number of counters on that creature" uses the destroyed creature\'s counters', async () => {
    const gameId = 'test_draw_counters_on_destroyed_creature';
    const { game } = await boot(gameId, '', [typed('vic', 'p2', 'Creature — Bear', { '+1/+1': 2, charge: 1 })]);
    castSpell(game, 'Destroy target creature. You draw X cards and you lose X life, where X is the number of counters on that creature.', ['vic']);
    expect(gaps(game.state)).toEqual([]);
    expect(game.state.battlefield.some((perm: any) => perm.id === 'vic')).toBe(false);
    expect(handIds(game)).toHaveLength(5);
    expect(Number(game.state.life.p1)).toBe(37);
    await resetGame(gameId);
  });
});
