import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import { registerResolutionHandlers, initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import '../src/state/modules/priority.js';

// AM-20: a dies trigger that divides damage among chosen targets (Gang of Devils) asks for its targets and the
// division, then deals the split; with no recorded division (AI) the executor splits evenly.
const GANG_OF_DEVILS = 'When Gang of Devils dies, it deals 3 damage divided as you choose among one, two, or three targets.';

function createMockIo(emitted: any[], sockets: any[] = []) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map(sockets.map((socket, index) => [socket.id || 's_' + index, socket])) },
  } as any;
}

function createMockSocket(playerId: string, emitted: any[], gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket = {
    id: playerId + '_socket',
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

function damageOf(state: any, id: string): number {
  const perm = (state.battlefield || []).find((entry: any) => entry.id === id);
  return Number(perm?.damageMarked ?? perm?.damage ?? 0);
}

function creature(id: string, controller: string, name: string, oracle = '') {
  return { id, controller, owner: controller, power: '3', toughness: '5', damageMarked: 0, counters: {},
    card: { id: id + '_card', name, type_line: 'Creature — Giant', power: '3', toughness: '5', oracle_text: oracle } };
}

const gameId = 'test_am20_divided_dies_trigger';

async function resetGame() {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

describe.each([['IR primary', '1'], ['legacy-first', '0']] as const)('divided-damage dies trigger (%s)', (_label, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createMockIo([]) as any);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  beforeEach(async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
    await resetGame();
  });
  afterEach(async () => {
    delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    await resetGame();
  });

  it('asks for targets and the division, then deals the chosen split', async () => {
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    const state = game.state as any;
    state.players = [{ id: 'p1', name: 'P1', spectator: false, life: 40 }, { id: 'p2', name: 'P2', spectator: false, life: 40 }];
    state.life = { p1: 40, p2: 40 };
    state.zones = { p1: { hand: [], graveyard: [], exile: [], library: [] }, p2: { hand: [], graveyard: [], exile: [], library: [] } };
    state.battlefield = [creature('gang', 'p1', 'Gang of Devils', GANG_OF_DEVILS), creature('giant', 'p2', 'Hill Giant'), creature('wurm', 'p2', 'Craw Wurm')];
    state.stack = [];
    state.damagePreventionEffects = [];
    const emitted: any[] = [];
    const { socket, handlers } = createMockSocket('p1', emitted, gameId);
    registerResolutionHandlers(createMockIo(emitted, [socket]) as any, socket as any);

    game.movePermanentToGraveyard('gang', true);
    const trigger = (state.stack || []).find((item: any) => /Gang of Devils/.test(String(item?.sourceName || '')));
    expect(trigger, 'stack=' + JSON.stringify(state.stack) + ' queue=' + JSON.stringify(ResolutionQueueManager.getQueue(gameId).steps.map((s: any) => s.type))).toBeTruthy();

    game.resolveTopOfStack();
    let queue = ResolutionQueueManager.getQueue(gameId);
    const targetStep = queue.steps.find((entry: any) => entry.type === ResolutionStepType.TARGET_SELECTION) as any;
    expect(targetStep, 'queue=' + JSON.stringify(queue.steps.map((s: any) => s.type))).toBeDefined();
    await handlers['submitResolutionResponse']({ gameId, stepId: String(targetStep.id), selections: ['giant', 'wurm'] });
    queue = ResolutionQueueManager.getQueue(gameId);
    const divisionStep = queue.steps.find((entry: any) => entry.type === ResolutionStepType.DAMAGE_DIVISION) as any;
    expect(divisionStep, 'queue=' + JSON.stringify(queue.steps.map((s: any) => s.type))).toBeDefined();
    expect(Number(divisionStep.totalAmount)).toBe(3);
    await handlers['submitResolutionResponse']({ gameId, stepId: String(divisionStep.id), selections: { giant: 1, wurm: 2 } });
    expect(damageOf(state, 'giant')).toBe(1);
    expect(damageOf(state, 'wurm')).toBe(2);
  });
});
