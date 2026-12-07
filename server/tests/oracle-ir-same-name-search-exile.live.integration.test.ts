import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// "Search its controller's graveyard, hand, and library for any number of cards with the same name as
// that permanent and exile them" (The End): parsed as a named-card exile keyed to the exiled target's
// name (not a "search residual" static), then "That player shuffles, then draws a card for each card
// exiled from their hand this way". Live path: the spell resolves from the stack through the server.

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

const END_TEXT = "Exile target creature or planeswalker. Search its controller's graveyard, hand, and library for any number of cards with the same name as that permanent and exile them. That player shuffles, then draws a card for each card exiled from their hand this way.";

describe('same-name search and exile keyed to an exiled permanent (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('exiles every card with the target\'s name from its controller\'s zones and draws for the hand ones', async () => {
    const gameId = 'test_same_name_search_exile_the_end';
    const bearPerm = {
      id: 'bear_bf', controller: 'p2', owner: 'p2', tapped: false, summoningSickness: false, counters: {},
      card: { id: 'bear_bf_card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '' },
    };
    const { game } = await boot(gameId, '', [bearPerm]);
    const card = (id: string, name: string, zone: string) => ({ id, name, type_line: name === 'Grizzly Bears' ? 'Creature — Bear' : 'Instant', zone, owner: 'p2' });
    const hand = [card('p2_h_bear1', 'Grizzly Bears', 'hand'), card('p2_h_bear2', 'Grizzly Bears', 'hand'), card('p2_h_o', 'Other', 'hand')];
    const library = [card('p2_l_bear', 'Grizzly Bears', 'library'), card('p2_l_a', 'Lib A', 'library'), card('p2_l_b', 'Lib B', 'library'), card('p2_l_c', 'Lib C', 'library')];
    const graveyard = [card('p2_g_bear', 'Grizzly Bears', 'graveyard'), card('p2_g_o', 'Other GY', 'graveyard')];
    game.state.zones.p2 = { hand, handCount: 3, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard, graveyardCount: 2, exile: [], exileCount: 0 };
    game.state.players[1].library = library.map((c) => ({ ...c }));
    game.libraries.set('p2', library.map((c) => ({ ...c })));
    game.state.battlefield = game.state.battlefield.filter((perm: any) => perm.id !== 'src_1');
    game.state.stack = [{
      id: 'spell_end', type: 'spell', controller: 'p1', owner: 'p1', targets: ['bear_bf'],
      card: { id: 'end_card', name: 'Test End', type_line: 'Instant', oracle_text: END_TEXT },
    }];
    game.resolveTopOfStack();
    expect(gaps(game.state)).toEqual([]);
    expect(game.state.battlefield.some((perm: any) => perm.id === 'bear_bf')).toBe(false);
    const exiledNames = game.state.zones.p2.exile.map((c: any) => String(c.name || c.card?.name));
    expect(exiledNames.filter((name: string) => name === 'Grizzly Bears')).toHaveLength(5);
    expect(game.state.zones.p2.graveyard.map((c: any) => c.id)).toEqual(['p2_g_o']);
    // Two bears left their hand, so they draw two of the three non-bear library cards.
    const p2Hand = game.state.zones.p2.hand.map((c: any) => c.id);
    expect(p2Hand).toHaveLength(3);
    expect(p2Hand).toContain('p2_h_o');
    expect(p2Hand.some((id: string) => id.includes('bear'))).toBe(false);
    expect(game.state.zones.p2.library.map((c: any) => c.name)).not.toContain('Grizzly Bears');
    expect(game.state.zones.p2.library).toHaveLength(1);
    await resetGame(gameId);
  });
});
