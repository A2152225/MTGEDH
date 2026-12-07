import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// Converge: "Draw X cards, where X is the number of colors of mana spent to
// cast this spell." The stack item's manaColorsSpent must survive into IR
// after the spell leaves the stack.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };

const SPECTRUM_TEXT =
  'Converge — Draw X cards, where X is the number of colors of mana spent to cast this spell. Then discard two cards.';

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

async function boot(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  state.players = ['p1', 'p2'].map((id, seat) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [], seat }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd', 'e'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 5, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = library.map((c) => ({ ...c }));
  state.players[0].hand = hand.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))], ['p2', []]]);
  state.battlefield = [];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}

async function answerDiscard(handlers: Record<string, Handler>, gameId: string) {
  const step = ResolutionQueueManager.getQueue(gameId).steps.find(
    (entry) => String(entry.type) === String(ResolutionStepType.DISCARD_SELECTION) || String(entry.type) === 'discard_selection',
  );
  if (!step) return;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  const ids = handIds({ state: (games.get(gameId as GameKey) as any)?.state } as any).slice(0, 2);
  const fromStep = Array.isArray((step as any).cardIds) ? (step as any).cardIds.slice(0, 2) : ids;
  await fn({ gameId, stepId: String(step.id), selections: fromStep, cancelled: false });
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('converge draw from colors of mana spent (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
  });

  it('parses draw X where X is colors of mana spent to cast this spell', () => {
    const ir = parseOracleTextToIR(SPECTRUM_TEXT, 'Brilliant Spectrum');
    const draw = ir.abilities[0]?.steps.find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({ kind: 'x' }));
    expect(draw?.whereX).toEqual(expect.objectContaining({
      kind: 'where',
      raw: expect.stringMatching(/number of colors of mana spent to cast this spell/i),
    }));
  });

  it('Brilliant Spectrum draws X equal to manaColorsSpent, then discards two', async () => {
    const gameId = `test_brilliant_spectrum_converge_${primary}`;
    const { game, handlers } = await boot(gameId);
    game.state.stack = [{
      id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets: [],
      manaColorsSpent: ['W', 'U', 'R'],
      manaSpentTotal: 4,
      card: {
        id: 'spell_card',
        name: 'Brilliant Spectrum',
        type_line: 'Sorcery',
        oracle_text: SPECTRUM_TEXT,
        manaColorsSpent: ['W', 'U', 'R'],
        manaSpentTotal: 4,
      },
    }];
    game.resolveTopOfStack();
    await answerDiscard(handlers, gameId);
    expect(gaps(game.state).filter((gap) => gap.startsWith('draw|'))).toEqual([]);
    expect(handIds(game)).toHaveLength(3);
    expect((game.state.zones.p1.graveyard || []).some((card: any) => card.name === 'Brilliant Spectrum' || card.id === 'spell_card' || String(card.name || '').includes('Hand') || String(card.name || '').includes('Lib'))).toBe(true);
    await resetGame(gameId);
  });
});
