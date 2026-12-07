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

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function creature(id: string, name: string, controller: string, text: string, extra: Record<string, unknown> = {}): any {
  return {
    id, controller, owner: controller, tapped: false, counters: {}, power: 4, toughness: 4,
    card: { id: `${id}_card`, name, type_line: 'Creature', power: '4', toughness: '4', oracle_text: text, ...extra },
  };
}

async function tickResolve(game: any, gameId: string) {
  for (let i = 0; i < 10; i++) {
    if (game.state.stack?.length && pendingSteps(gameId).length === 0) game.resolveTopOfStack();
    await Promise.resolve();
  }
}

function targetSelections(gameId: string): any[] {
  return pendingSteps(gameId).filter((step) => step.type === ResolutionStepType.TARGET_SELECTION);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('set-life / skip-combat / one-shot target prompts (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  async function setupCast(gameId: string, name: string, text: string, typeLine = 'Creature'): Promise<{ game: any; errors: any[] }> {
    const errors: Array<{ event: string; payload: unknown }> = [];
    await resetGame(gameId);
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    game.gameId = gameId;
    games.set(gameId as GameKey, game);
    const state = game.state;
    state.players = ['p1', 'p2'].map((id, seat) => ({
      id, name: id, spectator: false, life: 40, library: [], hand: [], graveyard: [], seat,
    }));
    state.life = { p1: 40, p2: 40 };
    state.zones = {
      p1: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    };
    state.players[0].hand = state.zones.p1.hand;
    state.players[1].hand = state.zones.p2.hand;
    game.libraries = new Map([['p1', []], ['p2', []]]);
    state.battlefield = [creature('bear', 'Grizzly Bears', 'p1', '')];
    state.stack = [{
      id: `spell_${name}`, type: 'spell', controller: 'p1', owner: 'p1', targets: [],
      card: { id: `${name}_card`, name, type_line: typeLine, power: '5', toughness: '5', oracle_text: text },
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
    return { game, errors };
  }

  it('queues at most one target prompt for "target player\'s life total becomes 10" and does not loop', async () => {
    const gameId = `test_set_life_once_${primary}`;
    const text = "When this creature enters, target player's life total becomes 10.";
    const { game, errors } = await setupCast(gameId, 'Magister Sphinx', text, 'Artifact Creature — Sphinx');
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    const prompts = targetSelections(gameId);
    expect(
      prompts.length,
      `expected at most one target prompt, got ${prompts.length}: ${JSON.stringify(pendingSteps(gameId).map((s: any) => s.type))}`,
    ).toBeLessThanOrEqual(1);
    const p1Life = game.state.life?.p1 ?? game.state.players[0].life;
    const p2Life = game.state.life?.p2 ?? game.state.players[1].life;
    const lifeAlreadySet = p1Life === 10 || p2Life === 10;
    expect(
      prompts.length > 0 || lifeAlreadySet,
      `expected a target prompt or a life total of 10; life=${JSON.stringify(game.state.life)}; pending=${JSON.stringify(pendingSteps(gameId).map((s: any) => ({ type: s.type, desc: s.description })))}`,
    ).toBe(true);
    await resetGame(gameId);
  });

  it('applies or prompts once for "target opponent skips their next combat phase"', async () => {
    const gameId = `test_skip_combat_once_${primary}`;
    const text = 'When this creature enters, target opponent skips their next combat phase.';
    const { game, errors } = await setupCast(gameId, 'Stonehorn Dignitary', text);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    const prompts = targetSelections(gameId);
    expect(prompts.length, `looped target prompts: ${prompts.length}`).toBeLessThanOrEqual(1);
    const skips = game.state.skipNextCombatPhaseEffects || [];
    const hasSkip = skips.some((effect: any) => String(effect.playerId) === 'p2' && Number(effect.remainingSkips) > 0);
    expect(
      prompts.length > 0 || hasSkip,
      `expected a skip-combat stamp or a single opponent prompt; skips=${JSON.stringify(skips)}; pending=${JSON.stringify(pendingSteps(gameId).map((s: any) => ({ type: s.type, desc: s.description })))}`,
    ).toBe(true);
    await resetGame(gameId);
  });

  it('queues at most one opponent target prompt for Atris pile ETB (not a prompt loop)', async () => {
    const gameId = `test_atris_once_${primary}`;
    const text = 'When Atris enters, target opponent looks at the top three cards of your library and separates them into a face-down pile and a face-up pile. Put one pile into your hand and the other into your graveyard.';
    const { errors } = await setupCast(gameId, 'Atris, Oracle of Half-Truths', text, 'Legendary Creature — Human Advisor');
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    const prompts = targetSelections(gameId);
    expect(prompts.length, `looped target prompts: ${prompts.length}`).toBeLessThanOrEqual(1);
    const anyPrompt = pendingSteps(gameId).length > 0;
    expect(
      anyPrompt || prompts.length <= 1,
      `Atris re-queued targets: ${JSON.stringify(pendingSteps(gameId).map((s: any) => ({ type: s.type, desc: s.description })))}`,
    ).toBe(true);
    await resetGame(gameId);
  });
});
