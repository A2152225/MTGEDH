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

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const NANTUKO_TEXT =
  'When this creature enters, you may discard any number of land cards. Put that many +1/+1 counters on this creature and draw that many cards.';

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

function zoneIds(game: any, zone: 'hand' | 'graveyard' | 'library'): string[] {
  return (game.state.zones.p1[zone] || []).map((card: any) => card.id);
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
  const library: Card[] = ['a', 'b', 'c', 'd'].map((s) => ({
    id: `p1_lib_${s}`,
    name: `Lib ${s}`,
    type_line: 'Instant',
    zone: 'library',
  }));
  const forest: Card = { id: 'p1_hand_forest', name: 'Forest', type_line: 'Basic Land — Forest', zone: 'hand' };
  const island: Card = { id: 'p1_hand_island', name: 'Island', type_line: 'Basic Land — Island', zone: 'hand' };
  const bolt: Card = { id: 'p1_hand_bolt', name: 'Lightning Bolt', type_line: 'Instant', zone: 'hand' };
  state.players = ['p1', 'p2'].map((id, seat) => ({
    id, name: id, spectator: false, life: 40, library: [], hand: [], seat,
  }));
  state.life = { p1: 40, p2: 40 };
  state.zones = {
    p1: {
      hand: [forest, island, bolt],
      handCount: 3,
      library: library.map((c) => ({ ...c })),
      libraryCount: 4,
      graveyard: [],
      graveyardCount: 0,
      exile: [],
      exileCount: 0,
    },
    p2: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
  };
  state.players[0].hand = state.zones.p1.hand;
  state.players[0].library = state.zones.p1.library;
  game.libraries = new Map([['p1', state.zones.p1.library], ['p2', []]]);
  const nantuko = {
    id: 'nantuko',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: {
      id: 'nantuko_card',
      name: 'Nantuko Cultivator',
      type_line: 'Creature — Insect Druid',
      oracle_text: NANTUKO_TEXT,
      power: '2',
      toughness: '2',
    },
  };
  state.battlefield = [nantuko];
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
  return { game, state, handlers, nantuko };
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('Nantuko Cultivator ETB discard lands then that many (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('parses optional any-number land discard, then that many counters and draw', () => {
    const ir = parseOracleTextToIR(NANTUKO_TEXT, 'Nantuko Cultivator');
    const steps = ir.abilities.flatMap((ability: any) => ability.steps || []);
    const discard = steps.find((step: any) => step.kind === 'discard');
    expect(discard?.amount).toEqual(expect.objectContaining({ kind: 'any_number' }));
    expect(discard?.optional).toBe(true);
    expect(String(discard?.target?.text || discard?.target?.raw || '')).toMatch(/land cards/i);
    const add = steps.find((step: any) => step.kind === 'add_counter');
    expect(add?.amount).toEqual(expect.objectContaining({ kind: 'reference_amount', raw: expect.stringMatching(/that many/i) }));
    expect(String(add?.target?.text || '')).toMatch(/this creature/i);
    const draw = steps.find((step: any) => step.kind === 'draw');
    expect(draw?.amount).toEqual(expect.objectContaining({ kind: 'reference_amount', raw: expect.stringMatching(/that many/i) }));
  });

  it('answered land discard puts that many +1/+1 counters on the source and draws that many', async () => {
    const gameId = `test_nantuko_etb_discard_lands_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers, nantuko } = await boot(gameId, errors);
    queueSelfETBTriggersForPermanent(game, nantuko as any, 'p1');
    expect(game.state.stack.length).toBeGreaterThan(0);
    game.resolveTopOfStack();
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    // Optional "you may" is presented first (legacy: the whole trigger; IR primary: the discard clause).
    const mayPrompt = pendingSteps(gameId).find((step) => {
      if (step.type !== ResolutionStepType.OPTION_CHOICE) return false;
      const ids = (step.options || []).map((entry: any) => String(entry?.id || ''));
      return ids.includes('yes') && ids.includes('no');
    });
    if (mayPrompt) {
      await fn({
        gameId,
        stepId: String(mayPrompt.id),
        playerId: 'p1',
        selections: ['yes'],
        cancelled: false,
      });
    }
    const prompt = pendingSteps(gameId).find((step) => step.type === ResolutionStepType.DISCARD_SELECTION);
    expect(prompt, `missing discard_selection; pending=${JSON.stringify(pendingSteps(gameId))}; gaps=${gaps(game.state).join(';')}`).toBeTruthy();
    const optionIds = ((prompt as any).hand || (prompt as any).options || (prompt as any).cards || [])
      .map((entry: any) => String(entry?.id || entry?.cardId || entry))
      .filter(Boolean);
    expect(optionIds.sort(), `options: ${JSON.stringify(optionIds)}`).toEqual(['p1_hand_forest', 'p1_hand_island']);
    await fn({
      gameId,
      stepId: String(prompt.id),
      playerId: 'p1',
      selections: ['p1_hand_forest', 'p1_hand_island'],
      cancelled: false,
    });
    for (let i = 0; i < 4; i++) {
      if (game.state.stack?.length && pendingSteps(gameId).length === 0) game.resolveTopOfStack();
      await Promise.resolve();
    }
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(
      gaps(game.state).filter((gap) => /^(discard|add_counter|draw)\|/.test(gap)),
      `gaps: ${gaps(game.state).join(';')}`,
    ).toEqual([]);
    expect(zoneIds(game, 'graveyard').sort()).toEqual(['p1_hand_forest', 'p1_hand_island']);
    const hand = zoneIds(game, 'hand');
    expect(hand).toContain('p1_hand_bolt');
    expect(hand.filter((id) => id.startsWith('p1_lib_'))).toHaveLength(2);
    expect(hand).toHaveLength(3);
    const onBoard = game.state.battlefield.find((perm: any) => perm.id === 'nantuko');
    expect(Number(onBoard?.counters?.['+1/+1'] || 0)).toBe(2);
    await resetGame(gameId);
  });
});
