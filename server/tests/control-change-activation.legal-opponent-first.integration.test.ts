import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializeAIResolutionHandler, initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { ensureGame } from '../src/socket/util.js';
import { games } from '../src/socket/socket.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import '../src/state/modules/priority.js';

// Round 8 item 3 (CR 602.2b): "Target opponent gains control of ~" activations choose the opponent
// before costs are paid. With no legal opponent the activation is refused and nothing is paid.
const gameId = 'test_control_change_legal_opponent_first';
type Emitted = Array<{ room?: string; event: string; payload: any }>;
const DEFECTOR = '{T}: Draw two cards. Target opponent gains control of Humble Defector. Activate only during your turn.';

function createMockIo(emitted: Emitted) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  } as any;
}

function createMockSocket(playerId: string, emitted: Emitted) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
  } as any;
  return { socket, handlers };
}

async function resetGame() {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  try { await deleteGame(gameId); } catch { /* fresh db */ }
}

function setup(p2Lost: boolean) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');
  const players = ['p1', 'p2'];
  (game as any).gameId = gameId;
  (game.state as any).players = players.map((id) => ({ id, name: id.toUpperCase(), spectator: false, life: 40, ...(id === 'p2' && p2Lost ? { hasLost: true } : {}) }));
  (game.state as any).life = { p1: 40, p2: 40 };
  (game.state as any).turnPlayer = 'p1';
  (game.state as any).priority = 'p1';
  (game.state as any).phase = 'main1';
  (game.state as any).step = 'MAIN1';
  (game.state as any).stack = [];
  (game.state as any).manaPool = Object.fromEntries(players.map((id) => [id, { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 }]));
  (game.state as any).zones = Object.fromEntries(players.map((id) => [id, {
    hand: [], handCount: 0, graveyard: [], graveyardCount: 0, library: [], libraryCount: 0, exile: [], exileCount: 0,
  }]));
  (game as any).libraries = new Map(players.map((id) => [id, []]));
  (game.state as any).battlefield = [{
    id: 'def', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {}, damage: 0,
    card: { id: 'def_card', name: 'Humble Defector', type_line: 'Creature — Human Rogue', power: '2', toughness: '1', oracle_text: DEFECTOR, zone: 'battlefield' },
  }];
  const emitted: Emitted = [];
  const io = createMockIo(emitted);
  const sockets: Record<string, Record<string, Function>> = {};
  for (const id of players) {
    const { socket, handlers } = createMockSocket(id, emitted);
    io.sockets.sockets.set(id, socket);
    registerGameActions(io, socket);
    registerInteractionHandlers(io, socket);
    registerResolutionHandlers(io, socket);
    sockets[id] = handlers;
  }
  return { game, emitted, sockets };
}

const errors = (emitted: Emitted) => emitted.filter((e) => e.event === 'error').map((e) => e.payload);
const defector = (game: any) => ((game.state as any).battlefield as any[]).find((p) => p.id === 'def');

describe('Control-change activation: legal opponent before costs (round 8 item 3)', () => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createMockIo([]) as any);
    initializeAIResolutionHandler(createMockIo([]) as any);
  });
  afterEach(async () => { await resetGame(); });

  it('no legal opponent: refused, the source stays untapped and no prompt is queued', async () => {
    await resetGame();
    const { game, emitted, sockets } = setup(true);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'def', abilityId: 'def_card-ability-0' });
    expect(errors(emitted).map((e) => e.code)).toContain('NO_VALID_TARGETS');
    expect(defector(game).tapped).toBe(false);
    expect(ResolutionQueueManager.getQueue(gameId).steps.filter((s: any) => s.status === 'pending')).toEqual([]);
  });

  it('with an opponent: the opponent prompt is queued as before', async () => {
    await resetGame();
    const { game, emitted, sockets } = setup(false);
    await sockets.p1.activateBattlefieldAbility({ gameId, permanentId: 'def', abilityId: 'def_card-ability-0' });
    expect(errors(emitted)).toEqual([]);
    const step = ResolutionQueueManager.getQueue(gameId).steps.find((s: any) => s.status === 'pending' && s.type === ResolutionStepType.PLAYER_CHOICE) as any;
    expect(step?.playerId).toBe('p1');
    expect(defector(game).tapped).toBe(true);
  });
});
