import { beforeAll, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, initDb, truncateEventsForUndo } from '../src/db/index.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';

// "Draw a card for each <counted thing>" amounts the where-X counter missed, so the draw stayed a
// draw|unknown_amount gap: a singular head noun with a qualifier ("creature you control with power
// 4 or greater"), another player's board ("tapped creature target player controls"), "the number
// of cards in your hand plus one", and "creature destroyed this way".
// Live paths: activated abilities and an ETB trigger resolved from the stack.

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

function pending(gameId: string, pid = 'p1'): any[] {
  return ResolutionQueueManager.getStepsForPlayer(gameId, pid as QueuePlayer) as unknown as any[];
}

function drawGaps(state: any): string[] {
  return (state.oracleAutomationGaps || [])
    .filter((gap: any) => gap.stepKind === 'draw')
    .map((gap: any) => `${gap.reasonCode}|${gap.raw}`);
}

function creature(id: string, controller: string, power: string, extra: Record<string, unknown> = {}) {
  return {
    id, controller, owner: controller, tapped: false, summoningSickness: false, counters: {}, ...extra,
    card: { id: `${id}_card`, name: `Creature ${id}`, type_line: 'Creature — Giant', power, toughness: power, oracle_text: '' },
  };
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

describe('draw "a card for each ..." counts (live)', () => {
  beforeAll(async () => {
    await initDb();
  });

  it('"for each creature you control with power 4 or greater" draws one per such creature', async () => {
    const gameId = 'test_draw_for_each_power_four';
    const { game, handlers } = await boot(gameId, '{T}: Draw a card for each creature you control with power 4 or greater.', [
      creature('big_a', 'p1', '5'), creature('big_b', 'p1', '4'), creature('small_c', 'p1', '2'), creature('opp_big', 'p2', '6'),
    ]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    expect(handIds(game).sort()).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"for each tapped creature target player controls" counts that player\'s tapped creatures', async () => {
    const gameId = 'test_draw_for_each_tapped_target_player';
    const effect = 'draw a card for each tapped creature target player controls.';
    const { game } = await boot(gameId, `When this creature enters, ${effect}`, [
      creature('opp_a', 'p2', '2', { tapped: true }), creature('opp_b', 'p2', '2', { tapped: true }),
      creature('opp_c', 'p2', '2'), creature('mine_t', 'p1', '2', { tapped: true }),
    ]);
    game.state.stack = [{
      id: 'trigger_draw_1', type: 'triggered_ability', controller: 'p1', source: 'src_1', permanentId: 'src_1',
      sourceName: 'Test Augur', description: effect, effect, triggerType: 'etb', mandatory: true,
      interveningIfSubjectPermanentId: 'src_1', targets: ['p2'],
    }];
    game.resolveTopOfStack();
    expect(handIds(game).sort()).toEqual(['p1_hand_x', 'p1_hand_y', 'p1_lib_a', 'p1_lib_b']);
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"cards equal to the number of cards in your hand plus one" draws hand size plus one', async () => {
    const gameId = 'test_draw_hand_plus_one';
    const { game, handlers } = await boot(gameId, '{T}: Draw cards equal to the number of cards in your hand plus one.');
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    expect(handIds(game)).toHaveLength(5);
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });

  it('"destroy all other creatures. Draw a card for each creature destroyed this way" draws per destroyed creature', async () => {
    const gameId = 'test_draw_for_each_destroyed';
    const { game, handlers } = await boot(gameId, '{T}: Destroy all other creatures. Draw a card for each creature destroyed this way.', [
      creature('vic_a', 'p1', '2'), creature('vic_b', 'p2', '3'), creature('vic_c', 'p2', '1'),
    ]);
    await handlers.activateBattlefieldAbility({ gameId, permanentId: 'src_1', abilityId: 'src_card-ability-0' });
    game.resolveTopOfStack();
    expect(game.state.battlefield.map((perm: any) => perm.id)).toEqual(['src_1']);
    expect(handIds(game)).toHaveLength(5);
    expect(drawGaps(game.state)).toEqual([]);
    await resetGame(gameId);
  });
});
