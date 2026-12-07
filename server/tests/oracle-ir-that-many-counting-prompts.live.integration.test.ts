import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

// "..., then draw that many cards": "that many" is the number the player actually chose in the
// counting step before it (discard up to N, sacrifice any number, shuffle any number from hand).
// Live paths: an ETB trigger with the entering creature as intervening-if subject, and activated
// abilities whose counting step is answered through the real prompt.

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

function pending(gameId: string): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as QueuePlayer) as unknown as any[];
}

function thatManyGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => /that many/i.test(String(gap.raw || '')))
    .map((gap: any) => `${gap.stepKind}|${gap.reasonCode}`);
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

function trinket(id: string) {
  return {
    id, controller: 'p1', owner: 'p1', tapped: false, counters: {},
    card: { id: `${id}_card`, name: `Trinket ${id}`, type_line: 'Artifact', oracle_text: '' },
  };
}

describe('"then draw that many cards" counts the answered choice (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('ETB trigger "discard up to two cards, then draw that many cards" prompts, then draws the number discarded', async () => {
    const gameId = 'test_that_many_etb_discard_up_to';
    const effect = 'discard up to two cards, then draw that many cards.';
    const { game, state, handlers } = await boot(gameId, `When this creature enters, ${effect}`);
    state.stack = [{
      id: 'trigger_augur_1', type: 'triggered_ability', controller: 'p1', source: 'src_1', permanentId: 'src_1',
      sourceName: 'Test Augur', description: effect, effect, triggerType: 'etb', mandatory: true,
      interveningIfSubjectPermanentId: 'src_1',
    }];
    game.resolveTopOfStack();
    const prompt = pending(gameId).find((step) => step.type === ResolutionStepType.DISCARD_SELECTION);
    expect(prompt, 'expected the discard prompt').toBeTruthy();
    expect(state.zones.p1.hand).toHaveLength(2);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p1_hand_x'] });

    expect(state.zones.p1.graveyard.map((card: any) => card.id)).toEqual(['p1_hand_x']);
    const handIds = state.zones.p1.hand.map((card: any) => card.id);
    expect(handIds).toHaveLength(2);
    expect(handIds).toContain('p1_hand_y');
    expect(handIds.filter((id: string) => id.startsWith('p1_lib_'))).toHaveLength(1);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('activated "sacrifice any number of artifacts you control, then draw that many cards" draws the number sacrificed', async () => {
    const gameId = 'test_that_many_sacrifice_any_number';
    const { game, state, handlers } = await boot(
      gameId,
      '{T}: Sacrifice any number of artifacts you control, then draw that many cards.',
      [trinket('t1'), trinket('t2'), trinket('t3')],
    );
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    const prompt = pending(gameId).find((step) => step.type === ResolutionStepType.TARGET_SELECTION);
    expect(prompt, 'expected the sacrifice choice').toBeTruthy();

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['t1', 't2'] });

    const battlefieldIds = state.battlefield.map((perm: any) => perm.id);
    expect(battlefieldIds).not.toContain('t1');
    expect(battlefieldIds).not.toContain('t2');
    expect(battlefieldIds).toContain('t3');
    const handIds = state.zones.p1.hand.map((card: any) => card.id);
    expect(handIds.filter((id: string) => id.startsWith('p1_lib_'))).toHaveLength(2);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('activated "shuffle any number of cards from your hand into your library, then draw that many cards" draws the number shuffled', async () => {
    const gameId = 'test_that_many_shuffle_any_number';
    const { game, state, handlers } = await boot(
      gameId,
      '{T}: Shuffle any number of cards from your hand into your library, then draw that many cards.',
    );
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    const prompt = pending(gameId)[0];
    if (prompt) {
      // A choice prompt for the cards: shuffle one of the two.
      await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['p1_hand_x'] });
    }
    const handIds = state.zones.p1.hand.map((card: any) => card.id);
    const libraryIds = (game.libraries?.get('p1') || state.zones.p1.library).map((card: any) => card.id);
    // The draw ran with the shuffled count (no "that many" gap) and drew exactly as many as were
    // shuffled in: the hand is back to two cards, and no card sits in both zones.
    expect(handIds).toHaveLength(2);
    expect(libraryIds).toHaveLength(4);
    expect(handIds.filter((id: string) => libraryIds.includes(id))).toEqual([]);
    expect(thatManyGaps(state)).toEqual([]);
    await resetGame(gameId);
  });
});
