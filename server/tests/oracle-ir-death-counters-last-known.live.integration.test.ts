import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      if (event === 'error') errors.push({ event, payload });
    },
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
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

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function creature(id: string, name: string, text: string, counters: Record<string, number>) {
  return {
    id,
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: { ...counters },
    power: 2,
    toughness: 3,
    card: {
      id: `${id}_card`,
      name,
      type_line: 'Creature',
      power: '2',
      toughness: '3',
      oracle_text: text,
    },
  };
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>, battlefield: any[]) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Draw ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: library.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = state.zones.p1.library;
  state.players[0].hand = state.zones.p1.hand;
  state.players[1].hand = state.zones.p2.hand;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  state.battlefield = battlefield;
  state.stack = [{
    id: 'spell_murder',
    type: 'spell',
    controller: 'p1',
    owner: 'p1',
    targets: [battlefield[0].id],
    card: {
      id: 'murder_card',
      name: 'Murder',
      type_line: 'Instant',
      oracle_text: 'Destroy target creature.',
    },
  }];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return game;
}

async function tickResolve(game: any, gameId: string) {
  for (let i = 0; i < 8; i++) {
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) game.resolveTopOfStack();
    await Promise.resolve();
  }
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('death-trigger last-known counters (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('draws cards equal to +1/+1 counters the creature had when it died', async () => {
    const gameId = `test_death_draw_counters_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const text = 'When this creature dies, draw a card for each +1/+1 counter on it.';
    const walker = creature('walker', 'Marketback Walker', text, { '+1/+1': 2 });
    const game = await boot(gameId, errors, [walker]);
    const libBefore = game.state.zones.p1.library.length;
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(draw|create_token)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    expect(game.state.zones.p1.hand.length, `hand=${JSON.stringify(game.state.zones.p1.hand.map((c: any) => c.name || c.id))}; lib=${game.state.zones.p1.library.length}; gy=${JSON.stringify(game.state.zones.p1.graveyard?.map((c: any) => c.name || c.id))}`).toBe(2);
    expect(game.state.zones.p1.library.length).toBe(libBefore - 2);
    await resetGame(gameId);
  });

  it('creates an X/X token where X is the +1/+1 counters the creature had when it died', async () => {
    const gameId = `test_death_token_counters_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const text = 'When Grakmaw, Skyclave Ravager dies, create an X/X black and green Hydra creature token, where X is the number of +1/+1 counters on Grakmaw.';
    const hydra = creature('grakmaw', 'Grakmaw, Skyclave Ravager', text, { '+1/+1': 3 });
    const game = await boot(gameId, errors, [hydra]);
    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(create_token|draw)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    const token = (game.state.battlefield || []).find((perm: any) =>
      /hydra/i.test(String(perm?.card?.name || perm?.name || perm?.card?.type_line || perm?.type_line || ''))
    );
    expect(token, `no hydra token; bf=${JSON.stringify(game.state.battlefield.map((p: any) => ({ id: p.id, name: p?.card?.name || p?.name, power: p.power, toughness: p.toughness })))}`).toBeTruthy();
    expect(Number(token.power ?? token.card?.power)).toBe(3);
    expect(Number(token.toughness ?? token.card?.toughness)).toBe(3);
    await resetGame(gameId);
  });
});
