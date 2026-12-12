import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initDb, createGameIfNotExists, deleteGame, getEvents } from '../src/db/index.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { registerResolutionHandlers, initializePriorityResolutionHandler } from '../src/socket/resolution.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { games } from '../src/socket/socket.js';
import { createInitialGameState } from '../src/state/index.js';
import { parseExileYouControlCost } from '../src/socket/interaction-handlers/activationExileYouControlCost.js';
import { toReplayEvents } from './helpers/replayDivergence.js';

function createNoopIo() {
  return { to: () => ({ emit: () => {} }), emit: () => {} } as any;
}

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>) {
  return {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
  } as any;
}

function createMockSocket(playerId: string, emitted: Array<{ event: string; payload: any }>) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false },
    rooms: new Set<string>(),
    on: (ev: string, fn: Function) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  } as any;
  return { socket, handlers };
}

describe('exile a permanent you control as an activation cost', () => {
  const gameId = 'test_exile_you_control_activation_cost';

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createNoopIo());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  beforeEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    await deleteGame(gameId);
  });

  afterEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    await deleteGame(gameId);
  });

  it('parses a battlefield exile cost and ignores graveyard exile', () => {
    expect(parseExileYouControlCost('{6}{B}, {T}, Exile a creature you control')).toEqual({
      count: 1,
      permanentType: 'creature',
      mustBeOther: false,
    });
    expect(parseExileYouControlCost('Exile another artifact you control')).toMatchObject({
      count: 1,
      permanentType: 'artifact',
      mustBeOther: true,
    });
    expect(parseExileYouControlCost('Exile a creature card from your graveyard')).toBeNull();
  });

  it('exiles the chosen creature before the ability is on the stack, and replay does it once', async () => {
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId);
    if (!game) throw new Error('ensureGame returned undefined');
    const p1 = 'p1';
    (game.state as any).players = [{ id: p1, name: 'P1', spectator: false, life: 40 }];
    (game.state as any).life = { [p1]: 40 };
    (game.state as any).turnPlayer = p1;
    (game.state as any).priority = p1;
    (game.state as any).stack = [];
    (game.state as any).battlefield = [
      {
        id: 'stone',
        controller: p1,
        owner: p1,
        tapped: false,
        card: {
          name: 'Test Stone',
          type_line: 'Legendary Artifact',
          oracle_text: 'Exile a creature you control: Harness Test Stone.',
        },
      },
      {
        id: 'bear',
        controller: p1,
        owner: p1,
        tapped: false,
        card: { id: 'bear_card', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      },
    ];
    (game.state as any).zones = {
      [p1]: { hand: [], graveyard: [], exile: [], handCount: 0, graveyardCount: 0, exileCount: 0 },
    };

    const emitted: Array<{ event: string; payload: any }> = [];
    const { socket, handlers } = createMockSocket(p1, emitted);
    socket.rooms.add(gameId);
    const io = createMockIo(emitted);
    registerResolutionHandlers(io, socket);
    registerInteractionHandlers(io, socket);

    const eventStart = getEvents(gameId).length;
    await handlers['activateBattlefieldAbility']({ gameId, permanentId: 'stone', abilityId: 'stone-ability-0' });

    const step = ResolutionQueueManager.getQueue(gameId).steps.find((entry: any) => entry?.exileAbilityAsCost === true) as any;
    expect(step?.sacrificeAbilityAsCost).toBe(true);
    expect(step?.validTargets?.some((target: any) => target.id === 'bear')).toBe(true);
    expect((game.state as any).battlefield.some((perm: any) => perm.id === 'bear')).toBe(true);

    await handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections: ['bear'] });

    expect((game.state as any).battlefield.some((perm: any) => perm.id === 'bear')).toBe(false);
    expect((game.state as any).battlefield.some((perm: any) => perm.id === 'stone')).toBe(true);
    const exile = (game.state as any).zones[p1].exile as any[];
    expect(exile.some((card: any) => card?.name === 'Grizzly Bears')).toBe(true);
    expect(String((game.state as any).stack?.[0]?.description || '').toLowerCase()).toContain('harness');

    const replayEvents = toReplayEvents(gameId, eventStart);
    expect(replayEvents.some((event: any) =>
      event.type === 'activateBattlefieldAbility' && event.exiledPermanentsForCost?.[0] === 'bear',
    )).toBe(true);

    const replayGame = createInitialGameState(`${gameId}_replay`);
    (replayGame.state as any).players = [{ id: p1, name: 'P1', spectator: false, life: 40 }];
    (replayGame.state as any).life = { [p1]: 40 };
    (replayGame.state as any).battlefield = [
      {
        id: 'stone',
        controller: p1,
        owner: p1,
        card: { name: 'Test Stone', type_line: 'Legendary Artifact' },
      },
      {
        id: 'bear',
        controller: p1,
        owner: p1,
        card: { id: 'bear_card', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
      },
    ];
    (replayGame.state as any).zones = {
      [p1]: { hand: [], graveyard: [], exile: [], handCount: 0, graveyardCount: 0, exileCount: 0 },
    };
    replayGame.replay!(replayEvents as any);
    expect((replayGame.state as any).battlefield.some((perm: any) => perm.id === 'bear')).toBe(false);
    expect((replayGame.state as any).zones[p1].exile.some((card: any) => card?.name === 'Grizzly Bears')).toBe(true);
    expect((replayGame.state as any).zones[p1].exile.filter((card: any) => card?.name === 'Grizzly Bears')).toHaveLength(1);
  });
});
