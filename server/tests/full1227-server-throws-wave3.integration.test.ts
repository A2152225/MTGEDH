import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { buildAiTargetSelectionStepResponse } from '../src/socket/resolution-handlers/aiTargetSelectionStepResponses.js';
import { getFilteredValidTargetsForStep } from '../src/socket/resolution-handlers/resolutionTargetSelectionDistinctTargetUtils.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';

function createMockIo() {
  const emitted: Array<{ room?: string; event: string; payload: any }> = [];
  const io: any = {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map() },
  };
  return { io, emitted };
}

function createMockSocket(playerId: string, gameId: string) {
  const handlers: Record<string, Function> = {};
  const emitted: Array<{ event: string; payload: any }> = [];
  const socket: any = {
    id: `sock_${playerId}`,
    rooms: new Set([gameId]),
    data: { playerId, gameId, spectator: false },
    on: (ev: string, fn: Function) => { handlers[ev] = fn; },
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
  };
  return { socket, handlers, emitted };
}

beforeAll(async () => {
  process.env.SQLITE_FILE = ':memory:';
  await initDb();
});

const cleanupGameIds: string[] = [];
afterEach(() => {
  while (cleanupGameIds.length > 0) {
    const id = cleanupGameIds.pop()!;
    ResolutionQueueManager.removeQueue(id);
    games.delete(id);
  }
});

describe('full_1227 server throws Wave 3 (Weight of Conscience shared-creature-type tap cost in AI response builder & pre-prompt guard)', () => {
  it('buildAiTargetSelectionStepResponse picks two creatures sharing a creature type when tapCostShareCreatureType is true', () => {
    const gameId = 'am66_w3_weight_ai_builder';
    cleanupGameIds.push(gameId);
    const beast = { id: 'p_beast', controller: 'p1', tapped: false, card: { name: 'Baloth', type_line: 'Creature — Beast' } };
    const soldier = { id: 'p_hum1', controller: 'p1', tapped: false, card: { name: 'Squire', type_line: 'Creature — Human Soldier' } };
    const wizard = { id: 'p_hum2', controller: 'p1', tapped: false, card: { name: 'Prodigal Sorcerer', type_line: 'Creature — Human Wizard' } };

    const game: any = {
      gameId,
      state: {
        players: [{ id: 'p1', name: 'P1', life: 40 }],
        battlefield: [beast, soldier, wizard],
      },
    };
    const step: any = {
      id: 'step_tap_shared',
      type: ResolutionStepType.TAP_UNTAP_TARGET,
      playerId: 'p1',
      sourceId: 'perm_weight',
      sourceName: 'Weight of Conscience',
      description: 'Tap two untapped creatures you control that share a creature type',
      mandatory: false,
      action: 'tap',
      targetCount: 2,
      tapOtherAbilityAsCost: true,
      tapCostShareCreatureType: true,
      targetFilter: { controller: 'you', tapStatus: 'untapped', types: ['creature'] },
    };

    const resp = buildAiTargetSelectionStepResponse(game, gameId, step, { getFilteredValidTargetsForStep } as any);
    expect(resp).toBeTruthy();
    expect(resp?.cancelled).toBe(false);
    expect((resp?.selections as any)?.targetIds).toEqual(['p_hum1', 'p_hum2']);
  });

  it('Weight of Conscience: activating when no two controlled creatures share a creature type rejects up front with INSUFFICIENT_TARGETS instead of opening a dead prompt', async () => {
    const gameId = 'am66_w3_weight_no_pair';
    cleanupGameIds.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { io } = createMockIo();
    const { socket, handlers, emitted } = createMockSocket('p1', gameId);
    io.sockets.sockets.set(socket.id, socket);

    const targetCreature = { id: 'p2_crit', controller: 'p2', owner: 'p2', tapped: false, card: { id: 'c_p2', name: 'Hill Giant', type_line: 'Creature — Giant' } };
    const weight = {
      id: 'perm_weight',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      attachedTo: 'p2_crit',
      card: {
        id: 'card_weight',
        name: 'Weight of Conscience',
        type_line: 'Enchantment — Aura',
        oracle_text: 'Enchant creature\nEnchanted creature can\'t attack.\nTap two untapped creatures you control that share a creature type: Exile enchanted creature.',
      },
    };
    const beast = { id: 'p1_beast', controller: 'p1', owner: 'p1', tapped: false, card: { id: 'c_b', name: 'Baloth', type_line: 'Creature — Beast' } };
    const goblin = { id: 'p1_gob', controller: 'p1', owner: 'p1', tapped: false, card: { id: 'c_g', name: 'Goblin', type_line: 'Creature — Goblin' } };

    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    Object.assign(game.state, {
      phase: 'precombatMain',
      step: 'MAIN1',
      turnPlayer: 'p1',
      activePlayer: 'p1',
      priority: 'p1',
      players: [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }],
      battlefield: [targetCreature, weight, beast, goblin],
      stack: [],
      manaPool: { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } },
      zones: { p1: { hand: [], graveyard: [], exile: [], library: [] }, p2: { hand: [], graveyard: [], exile: [], library: [] } },
    });
    games.set(gameId, game);
    registerInteractionHandlers(io, socket);

    await handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_weight',
      abilityId: 'card_weight-ability-0',
    });

    const err = emitted.find((e) => e.event === 'error');
    expect(err?.payload?.code).toBe('INSUFFICIENT_TARGETS');
    expect(ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any)).toEqual([]);
  });
});
