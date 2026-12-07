import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// "You may tap any number of untapped Gates you control. Draw a card for each Gate tapped this way."
// (Guild Summit): the player is asked which untapped Gates to tap (a TAP_UNTAP_TARGET prompt). The
// chosen Gates are tapped and the draw counts them. With no untapped Gate there is nothing to ask and
// nothing is drawn. Live path: the spell resolves from the stack, the answer goes through the socket.

type Handler = (payload: Record<string, unknown>) => unknown;
type GameKey = Parameters<typeof games.delete>[0];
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
  // ensureGame prefers GameManager's own map; drop the game there too so a reused id starts fresh.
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
  return game.state.zones.p1.hand.map((card: any) => card.id);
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

function castSpell(game: any, text: string, targets: string[]) {
  game.state.battlefield = game.state.battlefield.filter((perm: any) => perm.id !== 'src_1');
  game.state.stack = [{
    id: 'spell_1', type: 'spell', controller: 'p1', owner: 'p1', targets,
    card: { id: 'spell_card', name: 'Test Spell', type_line: 'Sorcery', oracle_text: text },
  }];
  game.resolveTopOfStack();
}

function typed(id: string, controller: string, typeLine: string, counters: Record<string, number> = {}) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters,
    card: { id: `${id}_card`, name: `Perm ${id}`, type_line: typeLine, power: '2', toughness: '2', oracle_text: '' },
  };
}

const TEXT = 'You may tap any number of untapped Gates you control. Draw a card for each Gate tapped this way.';

// Both resolution paths: legacy (Oracle IR primary off) and production (spell and trigger IR primary on).
describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('tap any number of matching permanents, then draw for each tapped this way (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });

  beforeEach(() => {
    // vitest.setup resets both flags to '0' before each test; opt in per mode.
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
    process.env.ORACLE_IR_TRIGGER_PRIMARY = primary;
  });

  it('asks which untapped Gates to tap and draws one card for each chosen Gate', async () => {
    const gameId = 'test_tap_any_number_gates_draw';
    const tappedGate = { ...typed('gate_c', 'p1', 'Land — Gate'), tapped: true };
    const { game, handlers } = await boot(gameId, '', [
      typed('gate_a', 'p1', 'Land — Gate'),
      typed('gate_b', 'p1', 'Land — Gate'),
      tappedGate,
      typed('forest', 'p1', 'Basic Land — Forest'),
      typed('gate_opp', 'p2', 'Land — Gate'),
    ]);
    castSpell(game, TEXT, []);
    const pending = ResolutionQueueManager.getQueue(gameId).steps.filter((step: any) => step.type === 'tap_untap_target');
    expect(pending).toHaveLength(1);
    const step: any = pending[0];
    expect(step.mandatory).toBe(false);
    expect(step.validTargetIds).toEqual(['gate_a', 'gate_b']);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y']);
    await handlers['submitResolutionResponse']({ gameId, stepId: step.id, selections: { targetIds: ['gate_a', 'gate_b'] } });
    const byId = (id: string) => game.state.battlefield.find((perm: any) => perm.id === id);
    expect(byId('gate_a').tapped).toBe(true);
    expect(byId('gate_b').tapped).toBe(true);
    expect(byId('forest').tapped).toBe(false);
    expect(byId('gate_opp').tapped).toBe(false);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    expect(gaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('with no untapped Gate there is no prompt, no draw and no gap', async () => {
    const gameId = 'test_tap_any_number_gates_none';
    const { game } = await boot(gameId, '', [{ ...typed('gate_c', 'p1', 'Land — Gate'), tapped: true }]);
    castSpell(game, TEXT, []);
    expect(ResolutionQueueManager.getQueue(gameId).steps.filter((step: any) => step.type === 'tap_untap_target')).toEqual([]);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y']);
    expect(gaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });
});
