import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// Jacob Hauken shape: "{T}: Draw a card, then exile a card from your hand face down. You may pay
// ... If you do, ...". The optional payment routes the ability through the Effect Program, whose
// command steps never reached the hand-card prompt bridge, so the exile stayed a move_zone choice
// gap. The Effect Program bridge now queues the same hand-card prompts as the direct path.
// Live path: activated ability resolved from the stack, answered through submitResolutionResponse.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];
type Card = { id: string; name: string; type_line: string; zone: string };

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

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  games.delete(gameId as GameKey);
  try {
    truncateEventsForUndo(gameId, 0);
  } catch {
    // fresh game
  }
  await deleteGame(gameId);
}

function pending(gameId: string, pid = 'p1'): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, pid as QueuePlayer) as unknown as any[];
}

function moveZoneGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => gap.stepKind === 'move_zone')
    .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
}

async function boot(gameId: string, sourceText: string, extraBattlefield: any[] = []) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [] }));
  state.life = { p1: 40, p2: 40 };
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Sorcery', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({ id: `p1_lib_${s}`, name: `Lib ${s}`, type_line: 'Instant', zone: 'library' }));
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].library = library.map((c) => ({ ...c }));
  game.libraries = new Map([['p1', library.map((c) => ({ ...c }))]]);
  state.battlefield = [{
    id: 'src_1', controller: 'p1', owner: 'p1', tapped: false, summoningSickness: false, counters: {},
    card: { id: 'src_card', name: 'Test Augur', type_line: 'Artifact Creature — Construct', power: '1', toughness: '1', oracle_text: sourceText },
  }, ...extraBattlefield];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const { socket, handlers } = createSocket('p1', gameId);
  const io = createIo();
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers };
}


const TEXT = '{T}: Draw a card, then exile a card from your hand face down. You may pay {1}. If you do, you gain 3 life.';

describe('Effect Program hand-card exile gets the hand-card prompt (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('"draw a card, then exile a card from your hand face down" with a later "you may pay" prompts for the exile', async () => {
    const gameId = 'test_ep_hand_choice_exile_face_down';
    const { game, handlers } = await boot(gameId, TEXT);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    const steps = pending(gameId);
    const prompt = steps.find((step) => step.moveChosenHandCardToExileChoice === true);
    expect(prompt, `expected the hand-card exile prompt; pending=${JSON.stringify(steps.map((s) => s.description))}`).toBeTruthy();
    const optionIds = (prompt.options || []).map((o: any) => o.id).sort();
    expect(optionIds).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a']);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p1_hand_y'] });

    // The Effect Program commits a new state object onto the game.
    const live = game.state;
    expect(live.zones.p1.hand.map((card: any) => card.id).sort()).toEqual(['p1_hand_x', 'p1_lib_a']);
    const exiled = live.zones.p1.exile.find((card: any) => card.id === 'p1_hand_y');
    expect(exiled, 'chosen card exiled').toBeTruthy();
    expect(exiled.faceDown).toBe(true);
    expect(moveZoneGaps(live)).toEqual([]);
    await resetGame(gameId);
  });
});
