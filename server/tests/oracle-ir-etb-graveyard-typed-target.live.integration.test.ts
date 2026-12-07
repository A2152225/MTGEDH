import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { queueSelfETBTriggersForPermanent } from '../src/state/modules/triggerEtbEntryEffects.js';

// "When this creature enters, return target Elf card from your graveyard to your hand": the
// graveyard prompt offers only cards the target phrase allows (CR 115.1), and with no legal card
// there is no prompt and nothing moves. Offering any card let the player pick one the effect then
// refused, which left a move_zone choice gap. Live path: the real self-ETB queue and prompt.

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

const EFFECT = 'return target Elf card from your graveyard to your hand.';
const elf = { id: 'gy_elf', name: 'Elvish Scout', type_line: 'Creature — Elf Scout', power: '1', toughness: '1', cmc: 1, zone: 'graveyard', owner: 'p1' };
const bear = { id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', cmc: 2, zone: 'graveyard', owner: 'p1' };

async function enter(gameId: string, graveyard: any[]) {
  const booted = await boot(gameId, `When this creature enters, ${EFFECT}`);
  const { game, state } = booted;
  state.zones.p1.graveyard = graveyard.map((card) => ({ ...card }));
  state.zones.p1.graveyardCount = graveyard.length;
  state.stack = [];
  queueSelfETBTriggersForPermanent(game, state.battlefield[0], 'p1' as never);
  return booted;
}

function graveyardPrompt(gameId: string): any {
  return pending(gameId).find((step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION);
}

describe('ETB "return target <type> card from your graveyard" offers only matching cards (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('offers only the Elf, and returns it', async () => {
    const gameId = 'test_etb_gy_typed_target_offer';
    const { game, state, handlers } = await enter(gameId, [elf, bear]);
    const prompt = graveyardPrompt(gameId);
    expect(prompt, 'expected the graveyard prompt').toBeTruthy();
    expect((prompt.validTargets || []).map((t: any) => t.id)).toEqual(['gy_elf']);

    await handlers.submitResolutionResponse({ gameId, stepId: String(prompt.id), selections: ['gy_elf'] });
    if (state.stack.length > 0) game.resolveTopOfStack();

    expect(state.zones.p1.hand.map((card: any) => card.id)).toContain('gy_elf');
    expect(state.zones.p1.graveyard.map((card: any) => card.id)).toEqual(['gy_bear']);
    expect(moveZoneGaps(state)).toEqual([]);
    await resetGame(gameId);
  });

  it('with no Elf in the graveyard there is no prompt and nothing moves', async () => {
    const gameId = 'test_etb_gy_typed_target_none';
    const { game, state } = await enter(gameId, [bear]);
    expect(graveyardPrompt(gameId)).toBeUndefined();
    if (state.stack.length > 0) game.resolveTopOfStack();

    expect(state.zones.p1.graveyard.map((card: any) => card.id)).toEqual(['gy_bear']);
    expect(state.zones.p1.hand.map((card: any) => card.id)).not.toContain('gy_bear');
    expect(moveZoneGaps(state)).toEqual([]);
    await resetGame(gameId);
  });
});
