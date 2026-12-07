import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

// A step the Oracle IR defers as a player choice is recorded in state.oracleAutomationGaps until the
// prompt that performs it is answered. Once answered, the record must go: the step was not skipped.
// Generic shapes: "draw a card, then discard a card" (discard selection), "scry N" (scry prompt).
const LOOT_TEXT = '{T}: Draw a card, then discard a card.';
const SCRY_TEXT = '{T}: Scry 2.';
const HAND_TO_BOTTOM_TEXT = '{T}: Draw a card, then put a card from your hand on the bottom of your library.';
const LAND_FROM_HAND_TEXT = '{T}: You may put a land card from your hand onto the battlefield.';
const DISCARD_THEN_DRAW_TEXT = '{T}: Discard up to two cards, then draw that many cards.';

type Emitted = Array<{ room?: string; event: string; payload: unknown }>;
type Handler = (payload: Record<string, unknown>) => unknown;
type TestCard = { id: string; name: string; type_line: string; zone: string };
type ZoneSet = { hand: TestCard[]; handCount: number; library: TestCard[]; libraryCount: number; graveyard: TestCard[]; graveyardCount: number; exile: TestCard[]; exileCount: number };
type LooseState = {
  players: Array<{ id: string; name: string; spectator: boolean; life: number; library: TestCard[]; hand: TestCard[] }>;
  life: Record<string, number>;
  zones: Record<string, ZoneSet>;
  battlefield: unknown[];
  stack: unknown[];
  turnPlayer: string;
  priority: string;
  activePlayer: string;
  phase: string;
  step: string;
  oracleAutomationGaps?: Array<{ sourceName?: string; raw?: string; classification?: string }>;
};
type LooseGame = { gameId: string; state: LooseState; libraries?: Map<string, TestCard[]>; resolveTopOfStack: () => void };
type QueueStep = { id: string; type: string; description?: string };
type MockIo = Parameters<typeof registerGameActions>[0];
type MockSocket = Parameters<typeof registerGameActions>[1];
type GameKey = Parameters<typeof games.delete>[0];
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

function createMockIo(emitted: Emitted) {
  return {
    to: (room: string) => ({
      emit: (event: string, payload: unknown) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  } as unknown as MockIo;
}

function createMockSocket(playerId: string, gameId: string, emitted: Emitted) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => emitted.push({ event, payload }),
  } as unknown as MockSocket;
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // no events recorded for a fresh test game
  }
  await deleteGame(gameId);
}

function installLibrary(game: LooseGame, playerId: string, cards: TestCard[]) {
  const player = game.state.players.find((entry) => entry.id === playerId);
  if (player) player.library = cards.map((card) => ({ ...card }));
  const zones = game.state.zones[playerId];
  zones.library = cards.map((card) => ({ ...card }));
  zones.libraryCount = cards.length;
  game.libraries = game.libraries || new Map();
  game.libraries.set(playerId, cards.map((card) => ({ ...card })));
}

function sourceGaps(game: LooseGame, sourceName: string): string[] {
  return (game.state.oracleAutomationGaps || [])
    .filter((gap) => gap.sourceName === sourceName)
    .map((gap) => `${gap.classification}:${gap.raw}`);
}

function pendingFor(gameId: string): QueueStep[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as unknown as QueueStep[];
}

describe('answered Oracle IR player choices are not automation gaps (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  async function boot(gameId: string, name: string, oracleText: string, extraHand: TestCard[] = []) {
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const live = ensureGame(gameId);
    if (!live) throw new Error('ensureGame returned undefined');
    const game = live as unknown as LooseGame;
    game.gameId = gameId;
    game.state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
    game.state.life = { p1: 40, p2: 40 };
    game.state.zones = {};
    for (const id of ['p1', 'p2']) {
      game.state.zones[id] = {
        hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0,
      };
    }
    const libraryCards = ['a', 'b', 'c', 'd'].map((suffix) => ({ id: `p1_lib_${suffix}`, name: `Card ${suffix}`, type_line: 'Instant', zone: 'library' }));
    const player = game.state.players[0];
    player.library = libraryCards.map((card) => ({ ...card }));
    game.state.zones.p1.library = libraryCards.map((card) => ({ ...card }));
    game.state.zones.p1.libraryCount = libraryCards.length;
    game.libraries = new Map([['p1', libraryCards.map((card) => ({ ...card }))]]);
    const handCard = { id: 'p1_hand_x', name: 'Hand Card', type_line: 'Sorcery', zone: 'hand' };
    game.state.zones.p1.hand = [handCard, ...extraHand];
    game.state.zones.p1.handCount = 1 + extraHand.length;
    game.state.battlefield = [{
      id: 'src_1', controller: 'p1', owner: 'p1', tapped: false,
      card: { id: 'src_card', name, type_line: 'Artifact', oracle_text: oracleText },
    }];
    game.state.stack = [];
    game.state.turnPlayer = 'p1';
    game.state.priority = 'p1';
    game.state.activePlayer = 'p1';
    game.state.phase = 'precombatMain';
    game.state.step = 'MAIN1';
    const emitted: Emitted = [];
    const { socket, handlers } = createMockSocket('p1', gameId, emitted);
    const io = createMockIo(emitted);
    registerGameActions(io, socket);
    registerResolutionHandlers(io, socket);
    registerInteractionHandlers(io, socket);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    return { game, handlers, emitted };
  }

  it('"draw a card, then discard a card": the discard prompt answered leaves no gap record', async () => {
    const gameId = 'test_answered_choice_gap_loot';
    const { game, handlers } = await boot(gameId, 'Test Looter', LOOT_TEXT);
    const prompt = pendingFor(gameId).find((entry) => entry.type === ResolutionStepType.DISCARD_SELECTION);
    expect(prompt, 'expected the discard prompt').toBeTruthy();
    expect(game.state.zones.p1.hand.map((card) => card.id)).toContain('p1_hand_x');
    expect(game.state.zones.p1.hand).toHaveLength(2);
    expect(sourceGaps(game, 'Test Looter').some((gap) => gap.startsWith('player_choice:'))).toBe(true);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt?.id), selections: ['p1_hand_x'] });

    expect(game.state.zones.p1.hand).toHaveLength(1);
    expect(game.state.zones.p1.graveyard.map((card) => card.id)).toEqual(['p1_hand_x']);
    expect(sourceGaps(game, 'Test Looter')).toEqual([]);
    await resetGame(gameId);
  });

  it('"scry 2": the scry prompt answered leaves no gap record', async () => {
    const gameId = 'test_answered_choice_gap_scry';
    const { game, handlers } = await boot(gameId, 'Test Scryer', SCRY_TEXT);
    const prompt = pendingFor(gameId).find((entry) => entry.type === ResolutionStepType.SCRY);
    expect(prompt, 'expected the scry prompt').toBeTruthy();
    expect(sourceGaps(game, 'Test Scryer').some((gap) => gap.startsWith('player_choice:'))).toBe(true);

    await handlers.submitResolutionResponse({
      gameId, stepId: String(prompt?.id), selections: { keepTopOrder: ['p1_lib_b'], bottomOrder: ['p1_lib_a'] },
    });

    expect(sourceGaps(game, 'Test Scryer')).toEqual([]);
    await resetGame(gameId);
  });

  it('"then put a card from your hand on the bottom of your library": the card prompt answered leaves no gap record', async () => {
    const gameId = 'test_answered_choice_gap_hand_bottom';
    const { game, handlers } = await boot(gameId, 'Test Errand', HAND_TO_BOTTOM_TEXT);
    const prompt = pendingFor(gameId).find((entry) => entry.type === ResolutionStepType.OPTION_CHOICE);
    expect(prompt, 'expected the hand card prompt').toBeTruthy();
    expect(sourceGaps(game, 'Test Errand').some((gap) => gap.startsWith('player_choice:'))).toBe(true);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt?.id), selections: ['p1_hand_x'] });

    expect(game.state.zones.p1.hand.map((card) => card.id)).not.toContain('p1_hand_x');
    const library = (game.libraries?.get('p1') || game.state.zones.p1.library).map((card) => card.id);
    expect(library[library.length - 1]).toBe('p1_hand_x');
    expect(sourceGaps(game, 'Test Errand')).toEqual([]);
    await resetGame(gameId);
  });

  it('"discard up to two cards, then draw that many cards": draws the number discarded after the answer', async () => {
    const gameId = 'test_answered_choice_gap_discard_then_draw_that_many';
    const extra = { id: 'p1_hand_y', name: 'Hand Card Y', type_line: 'Instant', zone: 'hand' };
    const { game, handlers } = await boot(gameId, 'Test Augur', DISCARD_THEN_DRAW_TEXT, [extra]);
    const prompt = pendingFor(gameId).find((entry) => entry.type === ResolutionStepType.DISCARD_SELECTION);
    expect(prompt, 'expected the discard prompt').toBeTruthy();
    expect(game.state.zones.p1.hand).toHaveLength(2);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt?.id), selections: ['p1_hand_x', 'p1_hand_y'] });

    expect(game.state.zones.p1.graveyard.map((card) => card.id).sort()).toEqual(['p1_hand_x', 'p1_hand_y']);
    const hand = game.state.zones.p1.hand.map((card) => card.id);
    expect(hand).toHaveLength(2);
    expect(hand.every((id) => id.startsWith('p1_lib_'))).toBe(true);
    expect(sourceGaps(game, 'Test Augur')).toEqual([]);
    await resetGame(gameId);
  });

  it('"you may put a land card from your hand onto the battlefield": the land prompt answered leaves no gap record', async () => {
    const gameId = 'test_answered_choice_gap_land_from_hand';
    const land = { id: 'p1_hand_forest', name: 'Forest', type_line: 'Basic Land — Forest', zone: 'hand' };
    const { game, handlers } = await boot(gameId, 'Test Wayfarer', LAND_FROM_HAND_TEXT, [land]);
    const prompt = pendingFor(gameId).find((entry) => entry.type === ResolutionStepType.KYNAIOS_CHOICE);
    expect(prompt, 'expected the land prompt').toBeTruthy();
    expect(sourceGaps(game, 'Test Wayfarer').some((gap) => gap.startsWith('player_choice:'))).toBe(true);

    await handlers.submitResolutionResponse({
      gameId, stepId: String(prompt?.id), selections: { choice: 'play_land', landCardId: 'p1_hand_forest' },
    });

    const onBattlefield = (game.state.battlefield as Array<{ card?: { id?: string } }>).map((perm) => perm.card?.id);
    expect(onBattlefield).toContain('p1_hand_forest');
    expect(sourceGaps(game, 'Test Wayfarer')).toEqual([]);
    await resetGame(gameId);
  });
});
