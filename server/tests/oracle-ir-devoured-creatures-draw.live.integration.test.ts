import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "draw a card for each creature it devoured" reads the count stamped when
// the Devour selection is answered, not the +1/+1 counters (which can change).

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const SKULL_TEXT =
  'Devour 1 (As this creature enters, you may sacrifice any number of creatures. It enters with that many +1/+1 counters on it.)\nWhen this creature enters, draw a card for each creature it devoured.';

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

function zoneHandIds(game: any): string[] {
  return (game.state.zones.p1.hand || []).map((card: any) => card.id);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function creature(id: string, name: string) {
  return {
    id,
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: { id: `${id}_card`, name, type_line: 'Creature — Beast', power: '2', toughness: '2', oracle_text: '' },
  };
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Lib ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: 4, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  const skull = {
    id: 'skull',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: {
      id: 'skull_card',
      name: 'Skullmulcher',
      type_line: 'Creature — Elemental',
      oracle_text: SKULL_TEXT,
      power: '3',
      toughness: '3',
    },
  };
  state.battlefield = [skull, creature('food_a', 'Food A'), creature('food_b', 'Food B')];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers, skull };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('draw a card for each creature it devoured (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses the ETB draw as a card for each creature it devoured', () => {
    const ir = parseOracleTextToIR(SKULL_TEXT, 'Skullmulcher');
    const draw = ir.abilities.flatMap((ability: any) => ability.steps || []).find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({
      kind: 'reference_amount',
      raw: expect.stringMatching(/for each creature it devoured/i),
    }));
  });

  it('stamps the devour count and the ETB draws that many cards', async () => {
    const gameId = `test_skullmulcher_devoured_draw_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers, skull } = await boot(gameId, errors);
    ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.DEVOUR_SELECTION,
      playerId: 'p1' as QueuePlayer,
      description: 'Devour 1',
      mandatory: true,
      devourValue: 1,
      creatureId: 'skull',
      creatureName: 'Skullmulcher',
      availableCreatures: [
        { permanentId: 'food_a', cardName: 'Food A' },
        { permanentId: 'food_b', cardName: 'Food B' },
      ],
    } as any);
    const devourStep = pendingSteps(gameId).find((step) => String(step.type).includes('devour'));
    expect(devourStep, 'missing devour_selection').toBeTruthy();
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    await fn({
      gameId,
      stepId: String(devourStep.id),
      playerId: 'p1',
      selections: ['food_a', 'food_b'],
      cancelled: false,
    });
    const onBoard = game.state.battlefield.find((perm: any) => perm.id === 'skull');
    expect(Number(onBoard?.creaturesDevoured), `errors: ${JSON.stringify(errors)}`).toBe(2);
    expect(Number(onBoard?.counters?.['+1/+1'] || 0)).toBe(2);
    queueSelfETBTriggersForPermanent(game, (onBoard || skull) as any, 'p1');
    expect(game.state.stack.length).toBeGreaterThan(0);
    game.resolveTopOfStack();
    for (let i = 0; i < 4; i++) {
      if (game.state.stack?.length && pendingSteps(gameId).length === 0) game.resolveTopOfStack();
      await Promise.resolve();
    }
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(gaps(game.state).filter((gap) => gap.startsWith('draw|')), `gaps: ${gaps(game.state).join(';')}`).toEqual([]);
    expect(zoneHandIds(game), `hand: ${zoneHandIds(game).join(',')}`).toHaveLength(2);
    await resetGame(gameId);
  });
});
