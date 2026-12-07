import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, getEffectivePower } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { dealCombatDamage } from '../src/state/modules/turn.js';
import GameManager from '../src/GameManager.js';

// Hunter's Prowess: "Until end of turn, target creature gets +N/+N and gains KEYWORD
// and \"Whenever this creature deals combat damage to a player, draw that many cards.\""
// The quoted draw must stay a granted trigger, not a top-level draw gap.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };

const HUNTERS_PROWESS =
  'Until end of turn, target creature gets +3/+3 and gains trample and "Whenever this creature deals combat damage to a player, draw that many cards."';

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

function handIds(game: any): string[] {
  return (game.state.zones.p1.hand || []).map((card: any) => card.id);
}

function drainStack(game: any, limit = 8) {
  for (let i = 0; i < limit && (game.state.stack || []).length > 0; i += 1) {
    game.resolveTopOfStack();
  }
}

async function boot(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 6, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = library.map((c) => ({ ...c }));
  state.players[0].hand = hand.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))]]);
  state.battlefield = [{
    id: 'vic', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
    card: { id: 'vic_card', name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
  }];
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
] as const)('get +N/+N and gain keyword and quoted combat-draw trigger (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
  });

  it('Hunter\'s Prowess pumps the target, grants trample, and draws that many on combat damage', async () => {
    const gameId = `test_hunters_prowess_granted_combat_draw_${primary}`;
    const { game } = await boot(gameId);
    game.state.stack = [{
      id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets: ['vic'],
      card: { id: 'spell_card', name: "Hunter's Prowess", type_line: 'Sorcery', oracle_text: HUNTERS_PROWESS },
    }];
    game.resolveTopOfStack();
    expect(gaps(game.state)).toEqual([]);
    const vic = game.state.battlefield.find((perm: any) => perm.id === 'vic');
    expect(getEffectivePower(vic, game.state)).toBe(5);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y']);

    vic.attacking = 'p2';
    vic.blockedBy = [];
    game.state.turnPlayer = 'p1';
    game.state.activePlayer = 'p1';
    game.state.phase = 'combat';
    game.state.step = 'COMBAT_DAMAGE';
    dealCombatDamage(game as any);
    drainStack(game);
    expect(game.state.players.find((p: any) => p.id === 'p2')?.life ?? game.state.life.p2).toBe(35);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b', 'p1_lib_c', 'p1_lib_d', 'p1_lib_e']);
    await resetGame(gameId);
  });
});
