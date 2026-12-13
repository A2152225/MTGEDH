import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/index.js';
import '../src/state/modules/priority.js';
import { registerResolutionHandlers, initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';

function createNoopIo() {
  return {
    to: (_room: string) => ({
      emit: (_event: string, _payload: any) => {
        // no-op
      },
    }),
    emit: (_event: string, _payload: any) => {
      // no-op
    },
  } as any;
}

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>, sockets: any[] = []) {
  return {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: {
      sockets: new Map(sockets.map((s, idx) => [`s_${idx}`, s])),
    },
  } as any;
}

function createMockSocket(playerId: string, emitted: Array<{ room?: string; event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false },
    rooms: new Set<string>(),
    on: (ev: string, fn: Function) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: any) => {
      emitted.push({ event, payload });
    },
  } as any;
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

describe('Remove-counters-as-activation-cost (source only) (integration)', () => {
  const gameId = 'test_remove_counters_activation_cost';

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createNoopIo() as any);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  beforeEach(async () => {
    await resetGame(gameId);
  });

  afterEach(async () => {
    await resetGame(gameId);
  });

  it('removes a counter from the source as a cost and puts the ability on the stack', async () => {
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');

    const p1 = 'p1';

    (game.state as any).players = [{ id: p1, name: 'P1', spectator: false, life: 40 }];
    (game.state as any).startingLife = 40;
    (game.state as any).life = { [p1]: 40 };

    // Deterministic priority baseline.
    (game.state as any).turnPlayer = p1;
    (game.state as any).priority = p1;

    (game.state as any).battlefield = [
      {
        id: 'src_1',
        controller: p1,
        owner: p1,
        tapped: false,
        counters: { '+1/+1': 2 },
        card: {
          name: 'Test Creature',
          type_line: 'Creature — Test',
          oracle_text: 'Remove a +1/+1 counter from Test Creature: Draw a card.',
          image_uris: { small: 'https://example.com/test.jpg' },
        },
      },
    ];

    (game.state as any).zones = {
      [p1]: { hand: [], graveyard: [], handCount: 0, graveyardCount: 0 },
    };

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket, handlers } = createMockSocket(p1, emitted);
    socket.rooms.add(gameId);
    const io = createMockIo(emitted, [socket]);

    registerResolutionHandlers(io as any, socket as any);
    registerInteractionHandlers(io as any, socket as any);

    expect(typeof handlers['activateBattlefieldAbility']).toBe('function');
    const fresh = createInitialGameState(`${gameId}_replay`);
    const { players, battlefield, zones, life } = game.state;
    Object.assign(fresh.state, structuredClone({ players, battlefield, zones, life, stack: [] }));
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'src_1', abilityId: 'src_1-ability-0' });

    const src = (game.state as any).battlefield.find((p: any) => p.id === 'src_1');
    expect(src).toBeDefined();
    expect(Number(src.counters?.['+1/+1'] || 0)).toBe(1);

    const stack = (game.state as any).stack || [];
    expect(stack.length).toBe(1);
    expect(String(stack[0].type)).toBe('ability');
    expect(String(stack[0].source)).toBe('src_1');
    expect(String(stack[0].description || '').toLowerCase()).toContain('draw a card');
    expect(stack[0].removedCountersForCost).toEqual([{ permanentId: 'src_1', counterType: '+1/+1', count: 1 }]);
    fresh.replay!(transformDbEventsForReplay(getEvents(gameId)));
    expect(fresh.state.battlefield[0].counters).toEqual(src.counters);
    expect((fresh.state.stack as any[])[0].removedCountersForCost).toEqual(stack[0].removedCountersForCost);
    expect(ResolutionQueueManager.getQueue(`${gameId}_replay`).steps).toEqual(ResolutionQueueManager.getQueue(gameId).steps);
    ResolutionQueueManager.removeQueue(`${gameId}_replay`);
  });
});
