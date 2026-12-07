import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, getEffectivePower } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import GameManager from '../src/GameManager.js';

// Draw counts read from what an earlier step did or from the bound target (no draw unknown_amount gap):
// "Draw a card for each counter removed this way" after "Remove all counters from target permanent", and
// "Draw cards equal to the mana value of target artifact or creature you control" (Fateful Handoff).
// Live path: the spell resolves from the stack through the server, with spell IR primary on as in
// production (the vitest harness defaults it off).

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

// Both resolution paths. In legacy mode (IR primary off) categorizeSpell gives these spells a
// target-only spec (TARGET_PERMANENT / TARGET_CREATURE) that makes no effects by itself.
describe.each([
  ['legacy', '0'],
  ['IR primary', '1'],
] as const)('draw counts from removed counters and a target\'s mana value (live, %s)', (_mode, primary) => {
  beforeAll(async () => {
    await initDb();
  });
  // vitest.setup.ts resets PRIMARY=0 before each test; opt in per mode.
  beforeEach(() => {
    process.env.ORACLE_IR_SPELL_PRIMARY = primary;
  });

  it('"Draw a card for each counter removed this way" counts every counter removed from the target', async () => {
    const gameId = 'test_draw_for_each_counter_removed';
    const { game } = await boot(gameId, '', [typed('vic', 'p2', 'Creature — Bear', { '+1/+1': 2, charge: 1 })]);
    castSpell(game, 'Remove all counters from target permanent. Draw a card for each counter removed this way.', ['vic']);
    expect(gaps(game.state)).toEqual([]);
    const vic = game.state.battlefield.find((perm: any) => perm.id === 'vic');
    expect(Object.values(vic.counters || {}).reduce((sum: number, n: any) => sum + Number(n || 0), 0)).toBe(0);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b', 'p1_lib_c']);
    await resetGame(gameId);
  });

  it('qualified target ("target nonland permanent you control", Nexus Mentality) removes all counters and draws that many', async () => {
    const gameId = 'test_draw_for_each_counter_removed_qualified';
    const { game } = await boot(gameId, '', [typed('own', 'p1', 'Artifact Creature — Golem', { '+1/+1': 1, oil: 1 })]);
    castSpell(game, 'Remove all counters from target nonland permanent you control. Draw a card for each counter removed this way.', ['own']);
    expect(gaps(game.state)).toEqual([]);
    const own = game.state.battlefield.find((perm: any) => perm.id === 'own');
    expect(Object.values(own.counters || {}).reduce((sum: number, n: any) => sum + Number(n || 0), 0)).toBe(0);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    await resetGame(gameId);
  });

  it('"Draw cards equal to the mana value of target artifact or creature you control" reads the target', async () => {
    const gameId = 'test_draw_mana_value_of_target';
    const golem = typed('art_a', 'p1', 'Artifact Creature — Golem');
    (golem.card as any).mana_value = 2;
    (golem.card as any).cmc = 2;
    (golem.card as any).mana_cost = '{2}';
    const { game } = await boot(gameId, '', [golem]);
    castSpell(game, 'Draw cards equal to the mana value of target artifact or creature you control. An opponent gains control of it.', ['art_a']);
    expect(gaps(game.state)).toEqual([]);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    expect(game.state.battlefield.find((perm: any) => perm.id === 'art_a')?.controller).toBe('p2');
    await resetGame(gameId);
  });

  // Target-only spells whose effect a legacy rider also knows: applied exactly once in both modes.
  it('"Double target creature\'s power until end of turn" doubles it once', async () => {
    const gameId = 'test_target_only_double_power';
    const { game } = await boot(gameId, '', [typed('bear', 'p1', 'Creature — Bear')]);
    castSpell(game, 'Double target creature\'s power until end of turn.', ['bear']);
    expect(gaps(game.state)).toEqual([]);
    const bear = game.state.battlefield.find((perm: any) => perm.id === 'bear');
    expect(getEffectivePower(bear, game.state)).toBe(4);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y']);
    await resetGame(gameId);
  });

  it('"Target creature gets +3/+0 until end of turn. Draw a card." pumps once and draws once', async () => {
    const gameId = 'test_target_only_pump_draw';
    const { game } = await boot(gameId, '', [typed('bear', 'p1', 'Creature — Bear')]);
    castSpell(game, 'Target creature gets +3/+0 until end of turn. Draw a card.', ['bear']);
    expect(gaps(game.state)).toEqual([]);
    const bear = game.state.battlefield.find((perm: any) => perm.id === 'bear');
    expect(getEffectivePower(bear, game.state)).toBe(5);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a']);
    await resetGame(gameId);
  });

  it('"Target creature can\'t be blocked this turn. Draw a card." draws once', async () => {
    const gameId = 'test_target_only_unblockable_draw';
    const { game } = await boot(gameId, '', [typed('bear', 'p1', 'Creature — Bear')]);
    castSpell(game, 'Target creature can\'t be blocked this turn. Draw a card.', ['bear']);
    expect(gaps(game.state)).toEqual([]);
    expect(handIds(game)).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a']);
    await resetGame(gameId);
  });
});
