import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { createInitialGameState } from '../src/state/index.js';

const HAILFIRE =
  'Repeat the following process X times. Each opponent loses 3 life unless that player sacrifices a nonland permanent of their choice or discards a card.';
const THORNPLATE =
  'When this creature enters, target opponent loses 3 life unless they sacrifice a nonland permanent of their choice or discard a card.';

type Handler = (payload: Record<string, unknown>) => unknown;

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

describe('unless sacrifice or discard punishers', () => {
  const gameId = 'test_oracle_ir_hailfire';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;
  const previousSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
  const previousTriggerPrimary = process.env.ORACLE_IR_TRIGGER_PRIMARY;

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    delete process.env.ORACLE_IR_SPELL_LEGACY;
    delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  afterEach(async () => {
    if (previousSpellPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
    else process.env.ORACLE_IR_SPELL_PRIMARY = previousSpellPrimary;
    if (previousTriggerPrimary === undefined) delete process.env.ORACLE_IR_TRIGGER_PRIMARY;
    else process.env.ORACLE_IR_TRIGGER_PRIMARY = previousTriggerPrimary;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test-only cleanup
    }
  });

  function boot(xValue = 1) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    const p2Hand = [{ id: 'p2-opt', name: 'Opt', type_line: 'Instant', zone: 'hand' }];
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: p2Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      battlefield: [{
        id: 'p2-bear',
        controller: p2,
        owner: p2,
        card: { id: 'p2-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      }],
      stack: [{
        id: 'hailfire_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        xValue,
        card: { id: 'hailfire_card', name: 'Torment of Hailfire', type_line: 'Sorcery', oracle_text: HAILFIRE, xValue },
        targets: [],
      }],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: p2Hand.map((entry) => ({ ...entry })), handCount: 1, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    (game as any).libraries = new Map([[p1, []], [p2, []]]);
    const io = createIo();
    const sockets = {
      p1: createSocket(p1, gameId),
      p2: createSocket(p2, gameId),
    };
    for (const entry of Object.values(sockets)) {
      registerResolutionHandlers(io as never, entry.socket as never);
    }
    (game as any).ctx = { ...(game as any).ctx, io, gameId, state: game.state };
    return { game, sockets };
  }

  function unlessPrompt() {
    return (ResolutionQueueManager.getQueue(gameId).steps as any[]).find(
      (step) => step.type === ResolutionStepType.OPTION_CHOICE && step.oracleIrUnlessSacrificesChoice === true && step.status !== 'completed',
    );
  }

  function pendingFollowUp() {
    return (ResolutionQueueManager.getQueue(gameId).steps as any[]).find(
      (step) => step.status !== 'completed' && (
        step.type === ResolutionStepType.TARGET_SELECTION
        || step.type === ResolutionStepType.GRAVEYARD_SELECTION
        || step.type === ResolutionStepType.DISCARD_SELECTION
      ),
    );
  }

  it('lets the opponent lose 3 life instead of sacrificing or discarding', async () => {
    const { game, sockets } = boot();
    resolveTopOfStack(game);
    const prompt = unlessPrompt();
    expect(prompt).toBeTruthy();
    expect(String(prompt.playerId)).toBe('p2');
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    expect(Number((game.state as any).life?.[p2] ?? (game.state as any).players.find((entry: any) => entry.id === p2).life)).toBe(37);
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'p2-bear')).toBe(true);
  });

  it('lets the opponent sacrifice a nonland permanent to avoid the life loss', async () => {
    const { game, sockets } = boot();
    resolveTopOfStack(game);
    const prompt = unlessPrompt();
    expect(prompt).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['sacrifice'],
    });
    const pendingSac = pendingFollowUp();
    if (pendingSac) {
      await sockets.p2.handlers.submitResolutionResponse({
        gameId,
        stepId: String(pendingSac.id),
        selections: ['p2-bear'],
      });
    }
    expect(Number((game.state as any).life?.[p2] ?? 40)).toBe(40);
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'p2-bear')).toBe(false);
  });

  it('lets the opponent discard a card to avoid the life loss', async () => {
    const { game, sockets } = boot();
    resolveTopOfStack(game);
    const prompt = unlessPrompt();
    expect(prompt).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['discard'],
    });
    const pendingDiscard = pendingFollowUp();
    if (pendingDiscard) {
      await sockets.p2.handlers.submitResolutionResponse({
        gameId,
        stepId: String(pendingDiscard.id),
        selections: ['p2-opt'],
      });
    }
    expect(Number((game.state as any).life?.[p2] ?? 40)).toBe(40);
    expect(((game.state as any).zones?.[p2]?.hand || []).some((card: any) => card.id === 'p2-opt')).toBe(false);
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'p2-bear')).toBe(true);
  });

  it('repeats the Hailfire process X times when X is 2', async () => {
    const { game, sockets } = boot(2);
    resolveTopOfStack(game);
    const first = unlessPrompt();
    expect(first).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(first.id),
      selections: ['decline'],
    });
    expect(Number((game.state as any).life?.[p2] ?? 40)).toBe(37);
    const second = unlessPrompt();
    expect(second).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(second.id),
      selections: ['decline'],
    });
    expect(Number((game.state as any).life?.[p2] ?? 40)).toBe(34);
    expect(unlessPrompt()).toBeFalsy();
  });

  it('replays the declined Hailfire life loss once from persist-order events', async () => {
    const { game, sockets } = boot();
    const start = getEvents(gameId).length;
    resolveTopOfStack(game);
    const prompt = unlessPrompt();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    const events = getEvents(gameId).slice(start).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    const replay = createInitialGameState(`${gameId}_replay`) as any;
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [{ id: 'p2-opt', name: 'Opt', type_line: 'Instant', zone: 'hand' }], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [{
        id: 'p2-bear',
        controller: p2,
        owner: p2,
        card: { id: 'p2-bear-card', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
      }],
      stack: [{
        id: 'hailfire_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        xValue: 1,
        card: { id: 'hailfire_card', name: 'Torment of Hailfire', type_line: 'Sorcery', oracle_text: HAILFIRE, xValue: 1 },
        targets: [],
      }],
    });
    replay.replay(events);
    expect(Number(replay.state.life?.[p2] ?? 40)).toBe(37);
    expect(Number(replay.state.life?.[p2] ?? 40)).not.toBe(34);
  });

  it('lets Thornplate Intimidator target opponent lose 3 life on ETB decline', async () => {
    const { game, sockets } = boot();
    (game.state as any).stack = [];
    (game.state as any).battlefield.push({
      id: 'thornplate',
      controller: p1,
      owner: p1,
      card: { id: 'thornplate-card', name: 'Thornplate Intimidator', type_line: 'Creature — Minotaur Warrior', oracle_text: THORNPLATE },
    });
    executeTriggerEffect(
      game as any,
      p1,
      'Thornplate Intimidator',
      'target opponent loses 3 life unless they sacrifice a nonland permanent of their choice or discard a card.',
      {
        id: 'thornplate_etb',
        source: 'thornplate',
        sourceId: 'thornplate',
        targetPlayer: p2,
        targets: [{ id: p2, kind: 'player' }],
      },
    );
    const prompt = unlessPrompt();
    expect(prompt).toBeTruthy();
    expect(String(prompt.playerId)).toBe('p2');
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompt.id),
      selections: ['decline'],
    });
    expect(Number((game.state as any).life?.[p2] ?? 40)).toBe(37);
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'p2-bear')).toBe(true);
  });
});
