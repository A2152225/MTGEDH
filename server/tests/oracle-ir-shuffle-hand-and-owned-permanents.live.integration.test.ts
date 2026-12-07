import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// The Great Aurora (and Sway of the Stars) shuffle each player's hand and the
// permanents they own into their library, then draw that many. Tokens count
// toward the draw and then cease to exist. Ownership, not control, is what matters.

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
  GameManager.deleteGame(gameId);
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

function zoneIds(game: any, playerId: string, zone: string): string[] {
  return (game.state.zones[playerId][zone] || []).map((card: any) => card.id);
}

async function boot(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const p1Hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Instant', zone: 'hand' }));
  const p2Hand: Card[] = [{ id: 'p2_hand_z', name: 'Hand Z', type_line: 'Instant', zone: 'hand' }];
  const p1Lib: Card[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  const p2Lib: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({ id: `p2_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand: p1Hand, handCount: 2, library: p1Lib.map((c) => ({ ...c })), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: p2Hand, handCount: 1, library: p2Lib.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = p1Lib.map((c) => ({ ...c }));
  state.players[1].library = p2Lib.map((c) => ({ ...c }));
  state.players[0].hand = p1Hand.map((c) => ({ ...c }));
  state.players[1].hand = p2Hand.map((c) => ({ ...c }));
  game.libraries = new Map([
    ['p1', p1Lib.map((c) => ({ ...c }))],
    ['p2', p2Lib.map((c) => ({ ...c }))],
  ]);
  const perm = (id: string, owner: string, controller: string, typeLine: string, token = false) => ({
    id, controller, owner, ownerId: owner, tapped: false, summoningSickness: false, counters: {}, isToken: token,
    card: { id: `${id}_card`, name: token ? 'Token Goat' : `Perm ${id}`, type_line: typeLine, power: '2', toughness: '2', oracle_text: '' },
  });
  state.battlefield = [
    perm('p1_own', 'p1', 'p1', 'Creature — Bear'),
    perm('p1_token', 'p1', 'p1', 'Creature — Goat', true),
    perm('p1_stolen', 'p1', 'p2', 'Creature — Elk'),
    perm('p2_own', 'p2', 'p2', 'Creature — Bird'),
  ];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const { socket } = createSocket('p1', gameId);
  const io = createIo();
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('shuffle hand and owned permanents, then draw that many (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
  });

  it('counts each player\'s hand cards, owned permanents (including tokens and ones they do not control), and draws that many', async () => {
    const gameId = `test_aurora_hand_and_owned_${primary}`;
    const { game } = await boot(gameId);
    game.state.stack = [{
      id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets: [],
      card: {
        id: 'spell_card',
        name: 'The Great Aurora',
        type_line: 'Sorcery',
        oracle_text: 'Each player shuffles all cards from their hand and all permanents they own into their library, then draws that many cards.',
      },
    }];
    game.resolveTopOfStack();
    expect(gaps(game.state)).toEqual([]);
    expect(game.state.battlefield).toEqual([]);
    // p1: 2 hand + 1 bear + 1 token + 1 stolen elk = 5. Token ceases and is not in the library.
    expect(zoneIds(game, 'p1', 'hand')).toHaveLength(5);
    expect(zoneIds(game, 'p1', 'library').includes('p1_token_card') || zoneIds(game, 'p1', 'library').includes('p1_token')).toBe(false);
    // p2: 1 hand + 1 bird = 2
    expect(zoneIds(game, 'p2', 'hand')).toHaveLength(2);
    await resetGame(gameId);
  });
});
