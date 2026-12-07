import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

function createIo() {
  return { to: () => ({ emit: () => undefined }), emit: () => undefined, sockets: { sockets: new Map() } };
}

function createSocket(playerId: string, gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  const handlers: Record<string, Handler> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => { handlers[ev] = fn; },
    emit: (event: string, payload: unknown) => { if (event === 'error') errors.push({ event, payload }); },
  };
  return { socket, handlers };
}

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as GameKey);
  try { truncateEventsForUndo(gameId, 0); } catch { /* fresh */ }
  await deleteGame(gameId);
}

function gaps(state: any): string[] {
  return (state.oracleAutomationGaps || []).map((gap: any) => `${gap.stepKind}|${gap.reasonCode}|${gap.raw}`);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function creature(id: string, name: string, controller: string): any {
  return {
    id, controller, owner: controller, tapped: false, counters: {}, power: 2, toughness: 2,
    card: { id: `${id}_card`, name, type_line: 'Creature — Beast', power: '2', toughness: '2', oracle_text: '' },
  };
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
] as const)('IR target-prompt fallback when no deterministic target (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('queues a target prompt for an ETB "target creature gets +X/+X" instead of gapping', async () => {
    const gameId = `test_target_pt_prompt_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    game.gameId = gameId;
    games.set(gameId as GameKey, game);
    const state = game.state;
    const gy = ['gy1', 'gy2'].map((id) => ({
      id, name: 'Grizzly Bears', type_line: 'Creature — Bear', zone: 'graveyard',
    }));
    state.players = ['p1', 'p2'].map((id, seat) => ({
      id, name: id, spectator: false, life: 40, library: [], hand: [], graveyard: id === 'p1' ? [...gy] : [], seat,
    }));
    state.life = { p1: 40, p2: 40 };
    state.zones = {
      p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [...gy], graveyardCount: gy.length, exile: [], exileCount: 0 },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    };
    state.players[0].hand = state.zones.p1.hand;
    state.players[0].graveyard = state.zones.p1.graveyard;
    state.players[1].hand = state.zones.p2.hand;
    game.libraries = new Map([['p1', []], ['p2', []]]);
    const text = 'When this creature enters, target creature gets +X/+X until end of turn, where X is the number of creature cards in your graveyard.';
    state.battlefield = [creature('bear', 'Grizzly Bears', 'p1')];
    state.stack = [{
      id: 'spell_pallbearer', type: 'spell', controller: 'p1', owner: 'p1', targets: [],
      card: {
        id: 'pallbearer_card', name: 'Gnarlroot Pallbearer', type_line: 'Creature — Treefolk Druid',
        power: '5', toughness: '5', oracle_text: text,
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

    game.resolveTopOfStack();
    await tickResolve(game, gameId);
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
      await tickResolve(game, gameId);
    }

    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    const prompts = pendingSteps(gameId).filter((step) =>
      step.type === ResolutionStepType.TARGET_SELECTION
      || /target creature/i.test(String(step.targetDescription || step.description || '')),
    );
    expect(
      prompts.length,
      `expected a target prompt; pending=${JSON.stringify(pendingSteps(gameId).map((s: any) => ({ type: s.type, desc: s.description })))}; gaps=${gaps(game.state).join(';')}; bf=${JSON.stringify(game.state.battlefield.map((p: any) => p.card?.name || p.id))}`,
    ).toBeGreaterThan(0);
    expect(
      gaps(game.state).filter((gap) => /modify_pt\|no_deterministic_target/.test(gap)),
      `sticky modify_pt gap after prompt queued: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    await resetGame(gameId);
  });
});
