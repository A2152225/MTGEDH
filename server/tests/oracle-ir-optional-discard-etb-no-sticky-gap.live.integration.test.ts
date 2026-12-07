import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';
import { queueDiscardChoicePromptsFromOracleIRResult } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerDiscardProliferatePrompts.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
type Card = { id: string; name: string; type_line: string; zone: string };
type QueuePlayer = Parameters<typeof ResolutionQueueManager.getStepsForPlayer>[1];

const MIASMA_TEXT =
  'When this creature enters, you may discard any number of cards. When you do, up to that many target creatures each get -2/-2 until end of turn.';

const BORBORYGMOS_TEXT =
  'When this creature enters, draw a card, then you may discard any number of land cards. When you discard one or more cards this way, target creature you control gets +X/+X until end of turn, where X is twice the number of land cards you discarded this way.';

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

function discardGaps(state: any): string[] {
  return gaps(state).filter((gap) => gap.startsWith('discard|'));
}

async function boot(gameId: string, errors: Array<{ event: string; payload: unknown }>, name: string, text: string) {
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
  const permanent = {
    id: 'etb_source',
    controller: 'p1',
    owner: 'p1',
    tapped: false,
    counters: {},
    card: {
      id: 'etb_source_card',
      name,
      type_line: 'Creature',
      oracle_text: text,
      power: '3',
      toughness: '3',
    },
  };
  state.battlefield = [permanent];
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
  return { game, state, handlers, permanent };
}

async function resolveUntilDiscardPrompt(game: any, gameId: string, handlers: Record<string, Handler>): Promise<any> {
  queueSelfETBTriggersForPermanent(game, game.state.battlefield[0], 'p1');
  expect(game.state.stack.length).toBeGreaterThan(0);
  game.resolveTopOfStack();
  const fn = handlers.submitResolutionResponse;
  if (!fn) throw new Error('missing submitResolutionResponse');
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
  return pendingSteps(gameId).find((step) => step.type === ResolutionStepType.DISCARD_SELECTION);
}

describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('optional-discard ETB does not leave a sticky discard gap (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createIo() as never);
  });
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('Miasma-style any-number discard queues DISCARD_SELECTION and drops the choice gap', async () => {
    const gameId = `test_optional_discard_miasma_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Miasma Demon', MIASMA_TEXT);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(
      prompt,
      `missing discard_selection; pending=${JSON.stringify(pendingSteps(gameId))}; gaps=${gaps(game.state).join(';')}`,
    ).toBeTruthy();
    expect(discardGaps(game.state), `sticky discard gaps: ${discardGaps(game.state).join(';')}`).toEqual([]);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    await resetGame(gameId);
  });

  it('Borborygmos-style draw then optional land discard drops the sticky land-discard gap', async () => {
    const gameId = `test_optional_discard_borborygmos_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Borborygmos and Fblthp', BORBORYGMOS_TEXT);
    const handBefore = (game.state.zones.p1.hand || []).map((card: any) => card.id);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(
      prompt,
      `missing discard_selection; pending=${JSON.stringify(pendingSteps(gameId))}; gaps=${gaps(game.state).join(';')}`,
    ).toBeTruthy();
    expect(discardGaps(game.state), `sticky discard gaps: ${discardGaps(game.state).join(';')}`).toEqual([]);
    const handAfter = (game.state.zones.p1.hand || []).map((card: any) => card.id);
    expect(handAfter.length, `draw should already have applied; hand=${handAfter.join(',')}`).toBe(handBefore.length + 1);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    await resetGame(gameId);
  });

  it('drops a resume discard gap by kind+raw when DISCARD_SELECTION is already pending (findSkipped null)', async () => {
    const gameId = `test_optional_discard_resume_gap_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Borborygmos and Fblthp', BORBORYGMOS_TEXT);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(prompt, `missing discard_selection; pending=${JSON.stringify(pendingSteps(gameId))}`).toBeTruthy();
    const raw = 'then you may discard any number of land cards';
    const planted = {
      id: 'planted-resume-discard-gap',
      stepKind: 'discard',
      reasonCode: 'player_choice_required',
      classification: 'player_choice',
      raw,
    };
    game.state.oracleAutomationGaps = [...(game.state.oracleAutomationGaps || []), planted];
    const result = { automationGaps: [planted], skippedSteps: [], appliedSteps: [] };
    queueDiscardChoicePromptsFromOracleIRResult(game, game.state, result as any, {
      controller: 'p1' as any,
      sourceName: 'Borborygmos and Fblthp',
      sourceId: 'etb_source',
      irCtx: { controllerId: 'p1', sourceName: 'Borborygmos and Fblthp', sourceId: 'etb_source' } as any,
    });
    expect(
      discardGaps(game.state),
      `resume sticky discard gaps: ${discardGaps(game.state).join(';')}; pending=${JSON.stringify(pendingSteps(gameId))}`,
    ).toEqual([]);
    expect((result.automationGaps || []).filter((gap: any) => gap.stepKind === 'discard')).toEqual([]);
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    await resetGame(gameId);
  });

  it('applies an empty any-number discard as 0 with no sticky gap', async () => {
    const gameId = `test_optional_discard_empty_zero_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Miasma Demon', MIASMA_TEXT);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(prompt, `missing discard_selection; pending=${JSON.stringify(pendingSteps(gameId))}`).toBeTruthy();
    const handBefore = (game.state.zones.p1.hand || []).map((card: any) => card.id);
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    await fn({
      gameId,
      stepId: String(prompt.id),
      playerId: 'p1',
      selections: [],
      cancelled: false,
    });
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(discardGaps(game.state), `sticky discard gaps after empty answer: ${discardGaps(game.state).join(';')}`).toEqual([]);
    expect(
      pendingSteps(gameId).filter((step) => step.type === ResolutionStepType.DISCARD_SELECTION),
      `pending discard after empty answer: ${JSON.stringify(pendingSteps(gameId))}`,
    ).toEqual([]);
    const handAfter = (game.state.zones.p1.hand || []).map((card: any) => card.id);
    expect(handAfter, 'answering 0 must leave the hand unchanged').toEqual(handBefore);
    await resetGame(gameId);
  });

  it('binds answered discard ids on IR resume so applyDiscardStep does not re-gap', async () => {
    const gameId = `test_optional_discard_bind_ids_${primary}`;
    const errors: Array<{ event: string; payload: unknown }> = [];
    const { game, handlers } = await boot(gameId, errors, 'Borborygmos and Fblthp', BORBORYGMOS_TEXT);
    const prompt = await resolveUntilDiscardPrompt(game, gameId, handlers);
    expect(prompt, `missing discard_selection; pending=${JSON.stringify(pendingSteps(gameId))}`).toBeTruthy();
    const forestId = 'p1_hand_forest';
    const fn = handlers.submitResolutionResponse;
    if (!fn) throw new Error('missing submitResolutionResponse');
    await fn({
      gameId,
      stepId: String(prompt.id),
      playerId: 'p1',
      selections: [forestId],
      cancelled: false,
    });
    expect(errors, `socket errors: ${JSON.stringify(errors)}`).toEqual([]);
    expect(discardGaps(game.state), `sticky discard gaps after land discard: ${discardGaps(game.state).join(';')}`).toEqual([]);
    expect(
      pendingSteps(gameId).filter((step) => step.type === ResolutionStepType.DISCARD_SELECTION),
      `pending discard after land discard: ${JSON.stringify(pendingSteps(gameId))}`,
    ).toEqual([]);
    const gy = game.state.zones.p1.graveyard || [];
    expect(
      gy.some((card: any) => String(card?.id) === forestId),
      `forest should be in the graveyard; gy=${gy.map((card: any) => card?.id).join(',')}`,
    ).toBe(true);
    expect((game.state.zones.p1.hand || []).some((card: any) => String(card?.id) === forestId)).toBe(false);
    await resetGame(gameId);
  });
});
