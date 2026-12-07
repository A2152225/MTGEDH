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
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "draw cards equal to the damage dealt to target opponent this turn" must
// read damageTakenThisTurnByPlayer for the bound target opponent — not the
// discarded-card count left in lastReferenceAmount by the prior optional discard.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const KNOLL_TEXT =
  'Flying\nWhen Knollspine Dragon enters, you may discard your hand and draw cards equal to the damage dealt to target opponent this turn.';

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

function zoneGraveyardIds(game: any): string[] {
  return (game.state.zones.p1.graveyard || []).map((card: any) => card.id);
}

function pendingSteps(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as any[];
}

function discardSelections(game: any, step: any): string[] {
  const fromStepCards = Array.isArray(step.cardIds) ? step.cardIds.map((id: unknown) => String(id)) : [];
  const fromStepHand = Array.isArray(step.hand)
    ? step.hand.map((card: any) => String(card?.id || card?.card?.id || card || '')).filter(Boolean)
    : [];
  const fromPlayer = (game.state.players.find((player: any) => player.id === 'p1')?.hand || [])
    .map((card: any) => String(card?.id || card?.card?.id || '')).filter(Boolean);
  const pool = fromStepCards.length > 0
    ? fromStepCards
    : fromStepHand.length > 0
      ? fromStepHand
      : fromPlayer.length > 0
        ? fromPlayer
        : zoneHandIds(game);
  const anyNumber = step.anyNumberDiscard === true;
  const count = Number(step.discardCount);
  if (anyNumber) return pool.slice();
  if (Number.isFinite(count) && count >= 0) return pool.slice(0, count);
  return pool.slice();
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Instant', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Lib ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: id === 'p1' ? 40 : 36, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 36 };
  state.zones = {
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 8, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  // Same array identity as the zone hand so discard prompts and draws stay in sync.
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  state.players[1].hand = state.zones.p2.hand;
  state.players[1].library = state.zones.p2.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', state.zones.p2.library]]);
  const knoll = {
    id: 'knoll',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: {
      id: 'knoll_card',
      name: 'Knollspine Dragon',
      type_line: 'Creature — Dragon',
      oracle_text: KNOLL_TEXT,
      power: '7',
      toughness: '5',
    },
  };
  state.battlefield = [knoll];
  state.stack = [];
  state.turnPlayer = 'p1';
  state.priority = 'p1';
  state.activePlayer = 'p1';
  state.phase = 'precombatMain';
  state.step = 'MAIN1';
  (state as any).damageTakenThisTurnByPlayer = { p1: 1, p2: 4 };
  const io = createIo();
  const { socket, handlers } = createSocket('p1', gameId, errors);
  registerGameActions(io as never, socket as never);
  registerResolutionHandlers(io as never, socket as never);
  registerInteractionHandlers(io as never, socket as never);
  return { game, state, handlers, knoll };
}

async function flush(game: any, gameId: string) {
  for (let i = 0; i < 4; i++) {
    if (Array.isArray(game.state.stack) && game.state.stack.length > 0 && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
    }
    await Promise.resolve();
  }
}

async function answerPrompts(game: any, handlers: Record<string, Handler>, gameId: string) {
  const seen: string[] = [];
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  for (let guard = 0; guard < 20; guard++) {
    await flush(game, gameId);
    const step = pendingSteps(gameId)[0];
    if (!step) break;
    const typ = String(step.type);
    seen.push(typ);
    let selections: string[] = ['yes'];
    if (/target/i.test(typ)) selections = ['p2'];
    else if (/discard/i.test(typ)) selections = discardSelections(game, step);
    await fn({ gameId, stepId: String(step.id), playerId: 'p1', selections, cancelled: false });
  }
  return seen;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('damage dealt to target opponent this turn (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses draw equal to the damage dealt to target opponent this turn', () => {
    const ir = parseOracleTextToIR(KNOLL_TEXT, 'Knollspine Dragon');
    const draw = ir.abilities.flatMap((ability: any) => ability.steps || []).find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({
      kind: 'reference_amount',
      raw: expect.stringMatching(/the damage dealt to target opponent this turn/i),
    }));
  });

  it('Knollspine ETB discards the hand and draws damage taken by the targeted opponent', async () => {
    const gameId = `test_knollspine_damage_to_opponent_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers, knoll } = await boot(gameId, errors);
    queueSelfETBTriggersForPermanent(game, knoll as any, 'p1');
    expect(game.state.stack.length).toBeGreaterThan(0);
    game.resolveTopOfStack();
    const seen = await answerPrompts(game, handlers, gameId);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(seen, `prompts: ${seen.join(",")} leftover: ${pendingSteps(gameId).map((s) => s.type).join(",")} gaps: ${gaps(game.state).join(";")}`).toContain('target_selection');
    expect(gaps(game.state).filter((gap) => gap.startsWith('draw|'))).toEqual([]);
    expect(pendingSteps(gameId).map((step) => String(step.type))).toEqual([]);
    expect(zoneHandIds(game), `hand after resolve: ${zoneHandIds(game).join(',')}`).toHaveLength(4);
    expect(zoneHandIds(game)).not.toEqual(expect.arrayContaining(['p1_hand_x', 'p1_hand_y']));
    expect(zoneGraveyardIds(game), `graveyard: ${zoneGraveyardIds(game).join(',')}`).toEqual(
      expect.arrayContaining(['p1_hand_x', 'p1_hand_y']),
    );
    await resetGame(gameId);
  });
});
