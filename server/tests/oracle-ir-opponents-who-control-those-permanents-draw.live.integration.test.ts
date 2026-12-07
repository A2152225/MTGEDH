import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "You draw a card for each opponent who controls one or more of those permanents"
// counts opponents, not the permanents themselves.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string; owner?: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const SALVATION_TEXT =
  "Choose up to three target permanent cards in graveyards that were put there from the battlefield this turn. Return them to the battlefield tapped under their owners' control. You draw a card for each opponent who controls one or more of those permanents.";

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

function handIds(game: any): string[] {
  return (game.state.zones.p1.hand || []).map((card: any) => card.id);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function gyCard(id: string, name: string, owner: string) {
  return {
    id,
    name,
    type_line: 'Creature — Spirit',
    zone: 'graveyard',
    owner,
    putIntoGraveyardFromBattlefieldThisTurn: true,
  };
}

async function boot(gameId: string) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  initializePriorityResolutionHandler(gameId);
  const library: Card[] = Array.from({ length: 6 }, (_, i) => ({
    id: `p1_lib_${i + 1}`,
    name: `Lib ${i + 1}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  const p2A = gyCard('p2_gy_a', 'Opp A', 'p2');
  const p2B = gyCard('p2_gy_b', 'Opp B', 'p2');
  const p1A = gyCard('p1_gy_a', 'Own A', 'p1');
  const state = game.state;
  state.players = ['p1', 'p2'].map((id, seat) => ({ id, name: id, spectator: false, life: 40, library: [], hand: [], graveyard: [], seat }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: { hand: [], handCount: 0, library: library.map((c) => ({ ...c })), libraryCount: 6, graveyard: [p1A], graveyardCount: 1, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [p2A, p2B], graveyardCount: 2, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  state.players[0].graveyard = state.zones.p1.graveyard;
  state.players[1].hand = state.zones.p2.hand;
  state.players[1].library = state.zones.p2.library;
  state.players[1].graveyard = state.zones.p2.graveyard;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', state.zones.p2.library]]);
  state.battlefield = [];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers, targets: [p2A.id, p2B.id, p1A.id] };
}

async function answerPendingTargets(handlers: Record<string, Handler>, gameId: string, ids: string[]) {
  const step = pendingSteps(gameId).find((entry) => {
    const typ = String(entry?.type || '');
    return typ === String(ResolutionStepType.TARGET_SELECTION) || typ === 'target_selection' || typ === String(ResolutionStepType.OBJECT_CHOICE) || typ === 'object_choice' || entry?.chooseTarget === true;
  }) || ResolutionQueueManager.getQueue(gameId).steps.find((entry: any) => {
    const typ = String(entry?.type || '');
    return typ === String(ResolutionStepType.TARGET_SELECTION) || typ === 'target_selection' || typ === String(ResolutionStepType.OBJECT_CHOICE) || typ === 'object_choice';
  });
  if (!step) return;
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  await fn({ gameId, stepId: String(step.id), selections: ids, cancelled: false });
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('draw for each opponent who controls those permanents (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
  });

  it('parses a card for each opponent who controls one or more of those permanents', () => {
    const ir = parseOracleTextToIR(SALVATION_TEXT, 'Sudden Salvation');
    const move = ir.abilities[0]?.steps.find((step: any) => step.kind === 'move_zone');
    expect(move).toEqual(expect.objectContaining({
      to: 'battlefield',
      entersTapped: true,
      battlefieldController: { kind: 'owner_of_moved_cards' },
    }));
    const draw = ir.abilities[0]?.steps.find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({
      kind: 'reference_amount',
      raw: expect.stringMatching(/opponent who controls one or more of those permanents/i),
    }));
  });

  it('Sudden Salvation draws once when one opponent controls two of the returned permanents', async () => {
    const gameId = `test_sudden_salvation_those_permanents_${primary}`;
    const { game, handlers, targets } = await boot(gameId);
    game.state.stack = [{
      id: 'spell_1',
      type: 'spell',
      controller: 'p1',
      owner: 'p1',
      targets,
      card: {
        id: 'spell_card',
        name: 'Sudden Salvation',
        type_line: 'Instant',
        oracle_text: SALVATION_TEXT,
      },
    }];
    game.resolveTopOfStack();
    await answerPendingTargets(handlers, gameId, targets);
    expect(gaps(game.state).filter((gap) => gap.startsWith('draw|'))).toEqual([]);
    expect(handIds(game)).toHaveLength(1);
    const battlefield = game.state.battlefield || [];
    expect(battlefield.filter((perm: any) => perm.controller === 'p2')).toHaveLength(2);
    expect(battlefield.filter((perm: any) => perm.controller === 'p1')).toHaveLength(1);
    await resetGame(gameId);
  });
});
