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

// Converge ETB: "you may draw X cards, where X is the number of colors of mana
// spent to cast this spell." Colors on the entering permanent must reach the
// trigger IR context, not only instant/sorcery stack items.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const ARCHAIC_TEXT =
  'Vigilance\nConverge — When this creature enters, you may draw X cards, where X is the number of colors of mana spent to cast this spell. If you draw one or more cards this way, discard two cards.';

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

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>) {
  await resetGame(gameId);
  createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
  const game = ensureGame(gameId) as any;
  if (!game) throw new Error('ensureGame returned undefined');
  game.gameId = gameId;
  games.set(gameId as GameKey, game);
  const state = game.state;
  const hand: Card[] = ['x', 'y'].map((s) => ({ id: `p1_hand_${s}`, name: `Hand ${s}`, type_line: 'Instant', zone: 'hand' }));
  const library: Card[] = ['a', 'b', 'c', 'd', 'e'].map((s) => ({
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
    p1: { hand, handCount: 2, library: library.map((c) => ({ ...c })), libraryCount: 5, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  const colors = ['W', 'U', 'B'];
  const archaic = {
    id: 'archaic',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    manaColorsSpent: colors,
    manaSpentTotal: 4,
    card: {
      id: 'archaic_card',
      name: 'Transcendent Archaic',
      type_line: 'Creature — Avatar',
      oracle_text: ARCHAIC_TEXT,
      power: '6',
      toughness: '9',
      manaColorsSpent: colors,
      manaSpentTotal: 4,
    },
  };
  state.battlefield = [archaic];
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
  return { game, state, handlers, archaic };
}

async function answerPrompts(game: any, handlers: Record<string, Handler>, gameId: string) {
  const seen: string[] = [];
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
  for (let guard = 0; guard < 16; guard++) {
    if (Array.isArray(game.state.stack) && game.state.stack.length > 0 && pendingSteps(gameId).length === 0) {
      game.resolveTopOfStack();
    }
    await Promise.resolve();
    const step = pendingSteps(gameId)[0];
    if (!step) break;
    const typ = String(step.type);
    seen.push(typ);
    let selections: string[] = ['yes'];
    if (/discard/i.test(typ)) {
      const hand = (game.state.zones.p1.hand || []).map((card: any) => String(card.id));
      const count = Number(step.discardCount);
      selections = Number.isFinite(count) && count >= 0 ? hand.slice(0, count) : hand.slice(0, 2);
    }
    await fn({ gameId, stepId: String(step.id), playerId: 'p1', selections, cancelled: false });
  }
  return seen;
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('converge ETB draw from colors of mana spent (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses may draw X where X is colors of mana spent to cast this spell', () => {
    const ir = parseOracleTextToIR(ARCHAIC_TEXT, 'Transcendent Archaic');
    const draw = ir.abilities.flatMap((ability: any) => ability.steps || []).find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({ kind: 'x' }));
    expect(draw?.whereX).toEqual(expect.objectContaining({
      kind: 'where',
      raw: expect.stringMatching(/number of colors of mana spent to cast this spell/i),
    }));
  });

  it('Transcendent Archaic ETB draws X equal to manaColorsSpent, then discards two', async () => {
    const gameId = `test_transcendent_archaic_converge_etb_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers, archaic } = await boot(gameId, errors);
    queueSelfETBTriggersForPermanent(game, archaic as any, 'p1');
    expect(game.state.stack.length).toBeGreaterThan(0);
    game.resolveTopOfStack();
    const seen = await answerPrompts(game, handlers, gameId);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(gaps(game.state).filter((gap) => gap.startsWith('draw|')), `prompts: ${seen.join(',')} gaps: ${gaps(game.state).join(';')}`).toEqual([]);
    expect(pendingSteps(gameId).map((step) => String(step.type))).toEqual([]);
    // Started with 2, drew 3 colors, discarded 2.
    expect(zoneHandIds(game), `hand: ${zoneHandIds(game).join(',')} prompts: ${seen.join(',')}`).toHaveLength(3);
    expect((game.state.zones.p1.graveyard || []).length).toBeGreaterThanOrEqual(2);
    await resetGame(gameId);
  });
});
