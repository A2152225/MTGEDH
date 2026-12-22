import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import { createGameIfNotExists, deleteGame, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { chooseAIOptionalPaymentPromptSelection } from '../src/socket/ai-handlers/aiPileAndKeywordChoiceHandlers.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { resolveTopOfStack } from '../src/state/modules/stackResolveTopOfStackUtils.js';
import '../src/state/modules/priority.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

type Handler = (payload: Record<string, unknown>) => unknown;

function createIo() {
  return {
    to: () => ({ emit: () => undefined }),
    emit: () => undefined,
    sockets: { sockets: new Map() },
  };
}

function createSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Handler> = {};
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (ev: string, fn: Handler) => {
      handlers[ev] = fn;
    },
    emit: (event: string, payload: unknown) => {
      emitted.push({ event, payload });
    },
  };
  return { socket, handlers, emitted };
}

function liveCard(name: string) {
  const card = lookupLocalCardByNameSync(name) as Record<string, unknown> | null;
  if (!card || !String(card.oracle_text || '').trim()) {
    throw new Error('Missing live oracle text for ' + name);
  }
  return card;
}

function pending(gameId: string) {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).filter((step) => step.status !== 'completed');
}

function basicForest(id: string) {
  return {
    id,
    name: 'Forest',
    type_line: 'Basic Land — Forest',
    oracle_text: '({T}: Add {G}.)',
    mana_cost: '',
    cmc: 0,
    zone: 'library',
  };
}

describe('prompt-loop regression: up-to-X library search (X=0 / fail-to-find) and repeat-process exhaustion', () => {
  const gameId = 'test_am53_prompt_loop_search_and_repeat';
  const p1 = 'p1' as PlayerID;
  const p2 = 'p2' as PlayerID;

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
  });

  beforeEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test cleanup
    }
  });

  afterEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try {
      await deleteGame(gameId);
    } catch {
      // test cleanup
    }
  });

  function boot(overrides: Record<string, unknown> = {}) {
    createGameIfNotExists(gameId, 'commander', 40, undefined, p1);
    const game = ensureGame(gameId) as any;
    if (!game) throw new Error('ensureGame returned undefined');
    games.set(gameId as any, game);
    const lib1 = [basicForest('f1'), basicForest('f2'), basicForest('f3')];
    Object.assign(game.state as any, {
      players: [
        { id: p1, name: 'P1', spectator: false, life: 40, hand: [], library: [...lib1], graveyard: [], exile: [] },
        { id: p2, name: 'P2', spectator: false, life: 40, hand: [], library: [], graveyard: [], exile: [] },
      ],
      life: { [p1]: 40, [p2]: 40 },
      turnPlayer: p1,
      priority: p1,
      battlefield: [],
      stack: [],
      zones: {
        [p1]: { hand: [], handCount: 0, library: [...lib1], libraryCount: lib1.length, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
        [p2]: { hand: [], handCount: 0, library: [], libraryCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0 },
      },
      ...overrides,
    });
    if (game.libraries && typeof game.libraries.set === 'function') {
      game.libraries.set(p1, [...((game.state.zones?.[p1]?.library) || lib1)]);
      game.libraries.set(p2, [...((game.state.zones?.[p2]?.library) || [])]);
    }
    const io = createIo();
    const s1 = createSocket(p1, gameId);
    const s2 = createSocket(p2, gameId);
    registerResolutionHandlers(io as any, s1.socket as any);
    registerResolutionHandlers(io as any, s2.socket as any);
    return { game, s1, s2 };
  }

  it("Jaheira's Respite with 0 attacking creatures resolves without queuing a 0-selection LIBRARY_SEARCH loop", () => {
    const { game } = boot();
    const card = liveCard("Jaheira's Respite");
    game.state.stack.push({
      id: 'stack_jaheira',
      type: 'spell',
      controller: p1,
      targets: [],
      card: { id: 'card_jaheira', ...card },
    });

    resolveTopOfStack(game);

    const remaining = pending(gameId);
    expect(remaining.filter((s: any) => s.type === ResolutionStepType.LIBRARY_SEARCH)).toHaveLength(0);
    expect((game.state.damagePreventionEffects || []).length).toBeGreaterThan(0);
  });

  it('Harvest Season with 0 tapped creatures resolves without queuing a 0-selection LIBRARY_SEARCH loop', () => {
    const { game } = boot();
    const card = liveCard('Harvest Season');
    game.state.stack.push({
      id: 'stack_harvest_0',
      type: 'spell',
      controller: p1,
      targets: [],
      card: { id: 'card_harvest_0', ...card },
    });

    resolveTopOfStack(game);

    const remaining = pending(gameId);
    expect(remaining.filter((s: any) => s.type === ResolutionStepType.LIBRARY_SEARCH)).toHaveLength(0);
  });

  it('Harvest Season with 2 tapped creatures accepts fail-to-find empty selection without re-prompting', async () => {
    const { game, s1 } = boot({
      battlefield: [
        { id: 'c1', controller: p1, owner: p1, tapped: true, card: { id: 'c1', name: 'Llanowar Elves', type_line: 'Creature — Elf Druid', power: '1', toughness: '1' } },
        { id: 'c2', controller: p1, owner: p1, tapped: true, card: { id: 'c2', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    const card = liveCard('Harvest Season');
    game.state.stack.push({
      id: 'stack_harvest_2',
      type: 'spell',
      controller: p1,
      targets: [],
      card: { id: 'card_harvest_2', ...card },
    });

    resolveTopOfStack(game);

    const searchStep = pending(gameId).find((s: any) => s.type === ResolutionStepType.LIBRARY_SEARCH);
    expect(searchStep).toBeDefined();
    expect(searchStep.minSelections).toBe(0);
    expect(searchStep.maxSelections).toBe(2);

    await s1.handlers.submitResolutionResponse({
      gameId,
      stepId: searchStep.id,
      selections: [],
      cancelled: false,
    });

    expect(pending(gameId).filter((s: any) => s.type === ResolutionStepType.LIBRARY_SEARCH)).toHaveLength(0);
  });

  it('Kindle the Carnage stops prompting to repeat once hand is empty, and AI declines repeating', async () => {
    const handCards = [
      { id: 'h1', name: 'Grizzly Bears', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2, zone: 'hand' },
      { id: 'h2', name: 'Hill Giant', type_line: 'Creature — Giant', mana_cost: '{3}{R}', cmc: 4, zone: 'hand' },
    ];
    const { game, s1 } = boot({
      battlefield: [
        { id: 'b1', controller: p2, owner: p2, tapped: false, card: { id: 'b1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      ],
    });
    game.state.zones[p1].hand = [...handCards];
    game.state.zones[p1].handCount = handCards.length;
    game.state.players[0].hand = [...handCards];

    const card = liveCard('Kindle the Carnage');
    game.state.stack.push({
      id: 'stack_kindle',
      type: 'spell',
      controller: p1,
      targets: [],
      card: { id: 'card_kindle', ...card },
    });

    resolveTopOfStack(game);

    // First discard selection
    const firstDiscard = pending(gameId).find((s: any) => s.type === ResolutionStepType.DISCARD_SELECTION);
    expect(firstDiscard).toBeDefined();
    await s1.handlers.submitResolutionResponse({
      gameId,
      stepId: firstDiscard.id,
      selections: ['h1'],
      cancelled: false,
    });

    // Repeat prompt should be offered while 1 card remains in hand
    const repeatStep = pending(gameId).find((s: any) => s.oracleIrRepeatProcessChoice === true);
    expect(repeatStep).toBeDefined();

    // AI should decline repeating an unbounded self-discard loop
    const aiPick = chooseAIOptionalPaymentPromptSelection(
      game,
      p1,
      repeatStep,
      repeatStep.options || [],
      (o: any) => String(o?.id || o || ''),
    );
    expect(aiPick.selections).toEqual(['decline']);

    // Human choosing repeat discards the last card; after hand is empty, no repeat prompt is queued
    await s1.handlers.submitResolutionResponse({
      gameId,
      stepId: repeatStep.id,
      selections: ['repeat'],
      cancelled: false,
    });

    expect((game.state.zones[p1].hand || []).length).toBe(0);
    expect(pending(gameId).filter((s: any) => s.oracleIrRepeatProcessChoice === true)).toHaveLength(0);
  });

  it('Forbidden Ritual stops prompting to repeat once no nontoken permanents remain, and AI declines repeating', async () => {
    const { game, s1 } = boot({
      battlefield: [
        { id: 'nt1', controller: p1, owner: p1, tapped: false, isToken: false, card: { id: 'nt1', name: 'Swamp', type_line: 'Basic Land — Swamp' } },
        { id: 'nt2', controller: p1, owner: p1, tapped: false, isToken: false, card: { id: 'nt2', name: 'Plains', type_line: 'Basic Land — Plains' } },
      ],
    });
    const card = liveCard('Forbidden Ritual');
    game.state.stack.push({
      id: 'stack_ritual',
      type: 'spell',
      controller: p1,
      targets: [p2],
      card: { id: 'card_ritual', ...card },
    });

    resolveTopOfStack(game);

    const firstSac = pending(gameId).find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION);
    expect(firstSac).toBeDefined();
    await s1.handlers.submitResolutionResponse({
      gameId,
      stepId: firstSac.id,
      selections: ['nt1'],
      cancelled: false,
    });

    const repeatStep = pending(gameId).find((s: any) => s.oracleIrRepeatProcessChoice === true);
    expect(repeatStep).toBeDefined();

    // AI should decline repeating an unbounded self-sacrifice loop
    const aiPick = chooseAIOptionalPaymentPromptSelection(
      game,
      p1,
      repeatStep,
      repeatStep.options || [],
      (o: any) => String(o?.id || o || ''),
    );
    expect(aiPick.selections).toEqual(['decline']);

    // Human choosing repeat sacrifices the last nontoken permanent; afterwards no repeat prompt is queued
    await s1.handlers.submitResolutionResponse({
      gameId,
      stepId: repeatStep.id,
      selections: ['repeat'],
      cancelled: false,
    });

    // If a target_selection was queued for nt2, answer it
    const secondSac = pending(gameId).find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION);
    if (secondSac) {
      await s1.handlers.submitResolutionResponse({
        gameId,
        stepId: secondSac.id,
        selections: ['nt2'],
        cancelled: false,
      });
    }

    const p1Nontoken = (game.state.battlefield || []).filter((p: any) => p.controller === p1 && !p.isToken);
    expect(p1Nontoken).toHaveLength(0);
    expect(pending(gameId).filter((s: any) => s.oracleIrRepeatProcessChoice === true)).toHaveLength(0);
  });
});
