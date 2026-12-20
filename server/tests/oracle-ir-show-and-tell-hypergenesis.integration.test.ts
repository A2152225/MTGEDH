import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { createInitialGameState } from '../src/state/index.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

const SHOW_AND_TELL =
  'Each player may put an artifact, creature, enchantment, or land card from their hand onto the battlefield.';
const HYPERGENESIS =
  'Starting with you, each player may put an artifact, creature, enchantment, or land card from their hand onto the battlefield. Repeat this process until no one puts a card onto the battlefield.';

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

function card(id: string, name: string, typeLine: string, extra: Record<string, unknown> = {}) {
  return { id, name, type_line: typeLine, zone: 'hand', ...extra };
}

describe('Show and Tell and Hypergenesis live IR put-from-hand', () => {
  const gameId = 'test_oracle_ir_show_and_tell';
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

  function boot(spellName: string, oracle: string, typeLine: string) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    const p1Hand = [
      card('p1-bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }),
      card('p1-opt', 'Opt', 'Instant'),
    ];
    const p2Hand = [
      card('p2-forest', 'Forest', 'Basic Land — Forest'),
      card('p2-shock', 'Shock', 'Instant'),
      card('p2-elf', 'Llanowar Elves', 'Creature — Elf Druid', { power: '1', toughness: '1' }),
    ];
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: p1Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: p2Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      battlefield: [],
      stack: [{
        id: 'spell_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        card: { id: 'spell_card', name: spellName, type_line: typeLine, oracle_text: oracle },
        targets: [],
      }],
      zones: {
        [p1]: { hand: p1Hand.map((entry) => ({ ...entry })), handCount: p1Hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: p2Hand.map((entry) => ({ ...entry })), handCount: p2Hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    (game as any).libraries = new Map([[p1, []], [p2, []]]);
    const io = createIo();
    const sockets = {
      p1: createSocket(p1, gameId),
      p2: createSocket(p2, gameId),
    };
    for (const entry of Object.values(sockets)) {
      registerGameActions(io as never, entry.socket as never);
      registerResolutionHandlers(io as never, entry.socket as never);
      registerInteractionHandlers(io as never, entry.socket as never);
    }
    return { game, sockets };
  }

  function putPrompts() {
    return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter(
      (step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION && step.status !== 'completed',
    );
  }

  function battlefieldNames(game: any): string[] {
    return ((game.state as any).battlefield || []).map((perm: any) => String(perm?.card?.name || perm?.name || ''));
  }

  function handIds(game: any, playerId: string): string[] {
    const fromZones = (game.state as any).zones?.[playerId]?.hand;
    if (Array.isArray(fromZones)) return fromZones.map((entry: any) => String(entry?.id || ''));
    const player = ((game.state as any).players || []).find((entry: any) => entry.id === playerId);
    return (player?.hand || []).map((entry: any) => String(entry?.id || ''));
  }

  it('lets each player put one matching card and leaves instants in hand', async () => {
    const { game, sockets } = boot('Show and Tell', SHOW_AND_TELL, 'Sorcery');
    resolveTopOfStack(game);

    const prompts = putPrompts();
    expect(prompts.map((step) => String(step.playerId)).sort()).toEqual(['p1', 'p2']);
    const p1Prompt = prompts.find((step) => step.playerId === 'p1');
    const offered = (p1Prompt.graveyardCards || p1Prompt.validTargets || []).map((entry: any) => String(entry.id || entry));
    expect(offered).toContain('p1-bear');
    expect(offered).not.toContain('p1-opt');

    await sockets.p1.handlers.submitResolutionResponse({ gameId, stepId: String(p1Prompt.id), selections: ['p1-bear'] });
    const p2Prompt = putPrompts().find((step) => step.playerId === 'p2');
    expect(p2Prompt).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({ gameId, stepId: String(p2Prompt.id), selections: ['p2-forest'] });

    expect(battlefieldNames(game)).toEqual(expect.arrayContaining(['Grizzly Bears', 'Forest']));
    expect(handIds(game, p1)).toContain('p1-opt');
    expect(handIds(game, p2)).toContain('p2-shock');
    expect(handIds(game, p1)).not.toContain('p1-bear');
    expect(handIds(game, p2)).not.toContain('p2-forest');
  });

  it('repeats Hypergenesis while a player still puts a card, then stops', async () => {
    const { game, sockets } = boot('Hypergenesis', HYPERGENESIS, 'Sorcery');
    resolveTopOfStack(game);

    const first = putPrompts();
    expect(first.length).toBeGreaterThanOrEqual(2);
    await sockets.p1.handlers.submitResolutionResponse({
      gameId,
      stepId: String(first.find((step) => step.playerId === 'p1').id),
      selections: ['p1-bear'],
    });
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(first.find((step) => step.playerId === 'p2').id),
      selections: ['p2-forest'],
    });

    const second = putPrompts();
    expect(second.length).toBeGreaterThanOrEqual(1);
    const p2Second = second.find((step) => step.playerId === 'p2');
    expect(p2Second).toBeTruthy();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(p2Second.id),
      selections: ['p2-elf'],
    });
    const p1Second = putPrompts().find((step) => step.playerId === 'p1');
    if (p1Second) {
      await sockets.p1.handlers.submitResolutionResponse({ gameId, stepId: String(p1Second.id), selections: [] });
    }

    const third = putPrompts();
    expect(third.length).toBeGreaterThanOrEqual(1);
    for (const prompt of third) {
      await sockets[prompt.playerId as 'p1' | 'p2'].handlers.submitResolutionResponse({
        gameId,
        stepId: String(prompt.id),
        selections: [],
      });
    }

    expect(battlefieldNames(game)).toEqual(expect.arrayContaining(['Grizzly Bears', 'Forest', 'Llanowar Elves']));
    expect(putPrompts()).toEqual([]);
  });

  it('replays Show and Tell puts once from persist-order events', async () => {
    const { game, sockets } = boot('Show and Tell', SHOW_AND_TELL, 'Sorcery');
    const start = getEvents(gameId).length;
    resolveTopOfStack(game);
    const prompts = putPrompts();
    await sockets.p1.handlers.submitResolutionResponse({
      gameId,
      stepId: String(prompts.find((step) => step.playerId === 'p1').id),
      selections: ['p1-bear'],
    });
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(putPrompts().find((step) => step.playerId === 'p2').id),
      selections: ['p2-forest'],
    });

    const events = getEvents(gameId).slice(start).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    expect(events.some((event: any) => event.type === 'oracleIrActionLikeBatchChoiceResolve')).toBe(true);

    const replay = createInitialGameState(`${gameId}_replay`) as any;
    const p1Hand = [
      card('p1-bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }),
      card('p1-opt', 'Opt', 'Instant'),
    ];
    const p2Hand = [
      card('p2-forest', 'Forest', 'Basic Land — Forest'),
      card('p2-shock', 'Shock', 'Instant'),
      card('p2-elf', 'Llanowar Elves', 'Creature — Elf Druid', { power: '1', toughness: '1' }),
    ];
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: p1Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: p2Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [],
      stack: [{
        id: 'spell_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        card: { id: 'spell_card', name: 'Show and Tell', type_line: 'Sorcery', oracle_text: SHOW_AND_TELL },
        targets: [],
      }],
      zones: {
        [p1]: { hand: p1Hand.map((entry) => ({ ...entry })), handCount: p1Hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: p2Hand.map((entry) => ({ ...entry })), handCount: p2Hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    replay.replay(events);
    expect(battlefieldNames(replay).filter((name) => name === 'Grizzly Bears')).toHaveLength(1);
    expect(battlefieldNames(replay).filter((name) => name === 'Forest')).toHaveLength(1);
    expect(handIds(replay, p1)).toContain('p1-opt');
  });

  it('replays Hypergenesis puts once from persist-order events', async () => {
    const { game, sockets } = boot('Hypergenesis', HYPERGENESIS, 'Sorcery');
    const start = getEvents(gameId).length;
    resolveTopOfStack(game);
    const first = putPrompts();
    await sockets.p1.handlers.submitResolutionResponse({
      gameId,
      stepId: String(first.find((step) => step.playerId === 'p1').id),
      selections: ['p1-bear'],
    });
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(first.find((step) => step.playerId === 'p2').id),
      selections: ['p2-forest'],
    });
    const second = putPrompts();
    await sockets.p2.handlers.submitResolutionResponse({
      gameId,
      stepId: String(second.find((step) => step.playerId === 'p2').id),
      selections: ['p2-elf'],
    });
    const p1Second = putPrompts().find((step) => step.playerId === 'p1');
    if (p1Second) {
      await sockets.p1.handlers.submitResolutionResponse({ gameId, stepId: String(p1Second.id), selections: [] });
    }
    for (const prompt of putPrompts()) {
      await sockets[prompt.playerId as 'p1' | 'p2'].handlers.submitResolutionResponse({
        gameId,
        stepId: String(prompt.id),
        selections: [],
      });
    }

    const events = getEvents(gameId).slice(start).map((event: any) => ({
      type: event.type,
      ...(event.payload || {}),
    }));
    expect(events.some((event: any) => event.type === 'oracleIrActionLikeBatchChoiceResolve')).toBe(true);

    const replay = createInitialGameState(`${gameId}_hypergenesis_replay`) as any;
    const p1Hand = [
      card('p1-bear', 'Grizzly Bears', 'Creature — Bear', { power: '2', toughness: '2' }),
      card('p1-opt', 'Opt', 'Instant'),
    ];
    const p2Hand = [
      card('p2-forest', 'Forest', 'Basic Land — Forest'),
      card('p2-shock', 'Shock', 'Instant'),
      card('p2-elf', 'Llanowar Elves', 'Creature — Elf Druid', { power: '1', toughness: '1' }),
    ];
    Object.assign(replay.state, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: p1Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: p2Hand.map((entry) => ({ ...entry })), library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      battlefield: [],
      stack: [{
        id: 'spell_stack',
        type: 'spell',
        controller: p1,
        owner: p1,
        card: { id: 'spell_card', name: 'Hypergenesis', type_line: 'Sorcery', oracle_text: HYPERGENESIS },
        targets: [],
      }],
      zones: {
        [p1]: { hand: p1Hand.map((entry) => ({ ...entry })), handCount: p1Hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: p2Hand.map((entry) => ({ ...entry })), handCount: p2Hand.length, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
    });
    replay.replay(events);
    expect(battlefieldNames(replay).filter((name) => name === 'Grizzly Bears')).toHaveLength(1);
    expect(battlefieldNames(replay).filter((name) => name === 'Forest')).toHaveLength(1);
    expect(battlefieldNames(replay).filter((name) => name === 'Llanowar Elves')).toHaveLength(1);
    expect(handIds(replay, p2)).toContain('p2-shock');
  });
});
