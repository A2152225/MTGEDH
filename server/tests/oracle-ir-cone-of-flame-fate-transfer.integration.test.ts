import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { createInitialGameState } from '../src/state/index.js';

const CONE = 'Cone of Flame deals 1 damage to any target, 2 damage to another target, and 3 damage to a third target.';
const SPIKE =
  'Serpentine Spike deals 2 damage to target creature, 3 damage to another target creature, and 4 damage to a third target creature. If a creature dealt damage this way would die this turn, exile it instead.';
const FATE = 'Move all counters from target creature onto another target creature.';

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, (payload: Record<string, unknown>) => unknown> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: (payload: Record<string, unknown>) => unknown) => {
      handlers[ev] = fn;
    },
    emit: () => undefined,
  };
  return { socket, handlers };
}

function creature(id: string, controller: string, toughness: string, counters: Record<string, number> = {}) {
  return {
    id,
    controller,
    owner: controller,
    counters: { ...counters },
    damage: 0,
    card: {
      id: `${id}-card`,
      name: id,
      type_line: 'Creature — Bear',
      power: toughness,
      toughness,
    },
  };
}

describe('Cone of Flame, Serpentine Spike, and Fate Transfer', () => {
  const gameId = 'test_oracle_ir_cone_fate';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    delete process.env.ORACLE_IR_SPELL_LEGACY;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  afterEach(async () => {
    if (previousPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousPrimary;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  function boot(stackItem: Record<string, unknown>, battlefield: any[]) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      battlefield,
      stack: [stackItem],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    (game as any).libraries = new Map([[p1, []], [p2, []]]);
    const io = createIo();
    const sockets = { p1: createSocket(p1, gameId), p2: createSocket(p2, gameId) };
    for (const entry of Object.values(sockets)) {
      registerResolutionHandlers(io as never, entry.socket as never);
    }
    (game as any).ctx = { ...(game as any).ctx, io, gameId, state: game.state };
    return game;
  }

  function damageOf(game: any, id: string): number {
    return Number(((game.state as any).battlefield || []).find((perm: any) => perm.id === id)?.damage || 0);
  }

  it('deals 1, 2, and 3 damage to the three chosen Cone of Flame targets', () => {
    const game = boot({
      id: 'cone_stack',
      type: 'spell',
      controller: p1,
      owner: p1,
      card: { id: 'cone_card', name: 'Cone of Flame', type_line: 'Sorcery', oracle_text: CONE },
      targets: [
        { id: 'c1', kind: 'permanent' },
        { id: 'c2', kind: 'permanent' },
        { id: 'c3', kind: 'permanent' },
      ],
    }, [
      creature('c1', p2, '9'),
      creature('c2', p2, '9'),
      creature('c3', p1, '9'),
      creature('untargeted', p2, '9'),
    ]);
    resolveTopOfStack(game);
    expect(damageOf(game, 'c1')).toBe(1);
    expect(damageOf(game, 'c2')).toBe(2);
    expect(damageOf(game, 'c3')).toBe(3);
    expect(damageOf(game, 'untargeted')).toBe(0);
    expect(Number((game.state as any).life?.[p2] ?? 40)).toBe(40);
  });

  it('exiles Serpentine Spike creatures that would die from the split damage', () => {
    const game = boot({
      id: 'spike_stack',
      type: 'spell',
      controller: p1,
      owner: p1,
      card: { id: 'spike_card', name: 'Serpentine Spike', type_line: 'Sorcery', oracle_text: SPIKE },
      targets: [
        { id: 's1', kind: 'permanent' },
        { id: 's2', kind: 'permanent' },
        { id: 's3', kind: 'permanent' },
      ],
    }, [
      creature('s1', p2, '2'),
      creature('s2', p2, '3'),
      creature('s3', p2, '4'),
      creature('survivor', p2, '5'),
    ]);
    resolveTopOfStack(game);
    const battlefieldIds = ((game.state as any).battlefield || []).map((perm: any) => perm.id);
    expect(battlefieldIds).not.toContain('s1');
    expect(battlefieldIds).not.toContain('s2');
    expect(battlefieldIds).not.toContain('s3');
    expect(battlefieldIds).toContain('survivor');
    const exile = ((game.state as any).zones?.[p2]?.exile) || [];
    expect(exile.map((card: any) => card.id).sort()).toEqual(['s1-card', 's2-card', 's3-card'].sort());
    const graveyard = ((game.state as any).zones?.[p2]?.graveyard) || [];
    expect(graveyard.some((card: any) => ['s1-card', 's2-card', 's3-card'].includes(card.id))).toBe(false);
  });

  it('moves every counter from the first Fate Transfer target onto the second', () => {
    const game = boot({
      id: 'fate_stack',
      type: 'spell',
      controller: p1,
      owner: p1,
      card: { id: 'fate_card', name: 'Fate Transfer', type_line: 'Sorcery', oracle_text: FATE },
      targets: [
        { id: 'from', kind: 'permanent' },
        { id: 'to', kind: 'permanent' },
      ],
    }, [
      creature('from', p2, '4', { '+1/+1': 2, charge: 1 }),
      creature('to', p1, '4', { '+1/+1': 1 }),
      creature('other', p2, '4', { '+1/+1': 3 }),
    ]);
    resolveTopOfStack(game);
    const from = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'from');
    const to = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'to');
    const other = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'other');
    expect(from?.counters || {}).toEqual({});
    expect(to?.counters).toEqual({ '+1/+1': 3, charge: 1 });
    expect(other?.counters).toEqual({ '+1/+1': 3 });
  });

  it('replays Cone of Flame damage once from persist-order events', () => {
    const game = boot({
      id: 'cone_stack',
      type: 'spell',
      controller: p1,
      owner: p1,
      card: { id: 'cone_card', name: 'Cone of Flame', type_line: 'Sorcery', oracle_text: CONE },
      targets: [
        { id: 'c1', kind: 'permanent' },
        { id: 'c2', kind: 'permanent' },
        { id: 'c3', kind: 'permanent' },
      ],
    }, [
      creature('c1', p2, '9'),
      creature('c2', p2, '9'),
      creature('c3', p1, '9'),
    ]);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game);
    const events = getEvents(gameId).slice(start).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    const replay = createInitialGameState(`${gameId}_replay`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [
        creature('c1', p2, '9'),
        creature('c2', p2, '9'),
        creature('c3', p1, '9'),
      ],
      stack: [{
        id: 'cone_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        card: { id: 'cone_card', name: 'Cone of Flame', type_line: 'Sorcery', oracle_text: CONE },
        targets: [
          { id: 'c1', kind: 'permanent' },
          { id: 'c2', kind: 'permanent' },
          { id: 'c3', kind: 'permanent' },
        ],
      }],
    });
    replay.replay(events);
    expect(Number(replay.state.battlefield.find((perm: any) => perm.id === 'c1')?.damage || 0)).toBe(1);
    expect(Number(replay.state.battlefield.find((perm: any) => perm.id === 'c2')?.damage || 0)).toBe(2);
    expect(Number(replay.state.battlefield.find((perm: any) => perm.id === 'c3')?.damage || 0)).toBe(3);
  });

  it('replays Fate Transfer counters once from persist-order events', () => {
    const game = boot({
      id: 'fate_stack',
      type: 'spell',
      controller: p1,
      owner: p1,
      card: { id: 'fate_card', name: 'Fate Transfer', type_line: 'Sorcery', oracle_text: FATE },
      targets: [
        { id: 'from', kind: 'permanent' },
        { id: 'to', kind: 'permanent' },
      ],
    }, [
      creature('from', p2, '4', { '+1/+1': 2, charge: 1 }),
      creature('to', p1, '4', { '+1/+1': 1 }),
    ]);
    const start = getEvents(gameId).length;
    resolveTopOfStack(game);
    const events = getEvents(gameId).slice(start).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    const replay = createInitialGameState(`${gameId}_replay`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [
        creature('from', p2, '4', { '+1/+1': 2, charge: 1 }),
        creature('to', p1, '4', { '+1/+1': 1 }),
      ],
      stack: [{
        id: 'fate_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        card: { id: 'fate_card', name: 'Fate Transfer', type_line: 'Sorcery', oracle_text: FATE },
        targets: [
          { id: 'from', kind: 'permanent' },
          { id: 'to', kind: 'permanent' },
        ],
      }],
    });
    replay.replay(events);
    const from = replay.state.battlefield.find((perm: any) => perm.id === 'from');
    const to = replay.state.battlefield.find((perm: any) => perm.id === 'to');
    expect(from?.counters || {}).toEqual({});
    expect(to?.counters).toEqual({ '+1/+1': 3, charge: 1 });
  });
});
