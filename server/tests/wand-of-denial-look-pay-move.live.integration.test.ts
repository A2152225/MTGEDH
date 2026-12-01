import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

// Generic "look at the top card ... you may pay N life. If you do, put it into ..." shape.
const WAND_TEXT = "{T}: Look at the top card of target player's library. If it's a nonland card, you may pay 2 life. If you do, put it into that player's graveyard.";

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

function zoneIds(game: LooseGame, playerId: string, zone: 'library' | 'graveyard'): string[] {
  const library = game.libraries?.get(playerId);
  if (zone === 'library' && library) return library.map((card) => card.id);
  const fromZones = game.state.zones[playerId]?.[zone];
  return (Array.isArray(fromZones) ? fromZones : []).map((card) => card.id);
}

function wandGaps(game: LooseGame): string[] {
  return (game.state.oracleAutomationGaps || [])
    .filter((gap) => gap.sourceName === 'Wand of Denial')
    .map((gap) => `${gap.classification}:${gap.raw}`);
}

function lifeOf(game: LooseGame, playerId: string): number {
  return Number(game.state.life[playerId]);
}

describe('Wand of Denial: look at the top card, optionally pay life, move that card (live)', () => {
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
  });

  afterEach(() => {
    if (previousSpellPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousSpellPrimary;
  });

  async function boot(gameId: string, topCard: TestCard) {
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
    installLibrary(game, 'p2', [topCard, { id: 'p2_second', name: 'Second', type_line: 'Instant', zone: 'library' }]);
    game.state.battlefield = [{
      id: 'wand_1',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      card: { id: 'wand_card', name: 'Wand of Denial', type_line: 'Artifact', oracle_text: WAND_TEXT },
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
    return { game, handlers };
  }

  async function activateAgainstP2(game: LooseGame, handlers: Record<string, Handler>, gameId: string) {
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'wand_1', abilityId: 'wand_card-ability-0' });
    const target = (ResolutionQueueManager.getQueue(gameId).steps as unknown as QueueStep[]).find(
      (entry) => entry.type === ResolutionStepType.TARGET_SELECTION,
    );
    expect(target, 'expected a target player prompt').toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: String(target?.id), selections: ['p2'] });
    game.resolveTopOfStack();
  }

  function payPrompt(gameId: string): QueueStep | undefined {
    return (ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as unknown as QueueStep[]).find(
      (entry) => entry.type === ResolutionStepType.OPTION_CHOICE,
    );
  }

  it('paying 2 life puts the looked-at nonland card into that player\'s graveyard', async () => {
    const gameId = 'test_wand_of_denial_pay';
    const { game, handlers } = await boot(gameId, { id: 'p2_top', name: 'Bolt', type_line: 'Instant', zone: 'library' });
    await activateAgainstP2(game, handlers, gameId);

    const prompt = payPrompt(gameId);
    expect(prompt, 'expected the optional pay-life prompt').toBeTruthy();
    expect(String(prompt?.description)).toMatch(/you may pay 2 life\. if you do, put it into that player's graveyard/i);
    expect(String(prompt?.description)).not.toMatch(/draw/i);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt?.id), selections: ['pay_life'] });

    expect(lifeOf(game, 'p1')).toBe(38);
    expect(zoneIds(game, 'p2', 'graveyard')).toContain('p2_top');
    expect(zoneIds(game, 'p2', 'library')).toEqual(['p2_second']);
    expect(zoneIds(game, 'p1', 'graveyard')).not.toContain('p2_top');
    expect(wandGaps(game)).toEqual([]);
    await resetGame(gameId);
  });

  it('declining keeps the card on top and the life total unchanged', async () => {
    const gameId = 'test_wand_of_denial_decline';
    const { game, handlers } = await boot(gameId, { id: 'p2_top', name: 'Bolt', type_line: 'Instant', zone: 'library' });
    await activateAgainstP2(game, handlers, gameId);

    const prompt = payPrompt(gameId);
    expect(prompt, 'expected the optional pay-life prompt').toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt?.id), selections: ['decline'] });

    expect(lifeOf(game, 'p1')).toBe(40);
    expect(zoneIds(game, 'p2', 'graveyard')).toEqual([]);
    expect(zoneIds(game, 'p2', 'library')).toEqual(['p2_top', 'p2_second']);
    expect(wandGaps(game)).toEqual([]);
    await resetGame(gameId);
  });
});
