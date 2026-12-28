import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createGameIfNotExists, initDb } from '../src/db/index.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { registerInteractionHandlers } from '../src/socket/interaction.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { continuePlaneswalkerAbilityAfterChosenX } from '../src/socket/interaction-handlers/interactionActivatePlaneswalkerContinueAfterX.js';
import { handleAIResolutionPaymentAndTargetSteps } from '../src/socket/ai-handlers/aiResolutionPaymentAndTargetSteps.js';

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

describe('full_1227 server throws Wave 2 (interaction.ts isManaAbility, Planeswalker generic abilityId & X targeting, Weight of Conscience AI)', () => {
  it('Propagator Drone: activating token-creation ability with quoted "Add {C}." uses the stack instead of being treated as a mana ability', async () => {
    const gameId = 'am66_w2_propagator_drone';
    cleanupGameIds.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { io } = createMockIo();
    const { socket, handlers, emitted } = createMockSocket('p1', gameId);
    io.sockets.sockets.set(socket.id, socket);

    const drone = {
      id: 'perm_drone',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      summoningSickness: false,
      counters: {},
      card: {
        id: 'card_drone',
        name: 'Propagator Drone',
        type_line: 'Creature — Eldrazi Drone',
        oracle_text: 'Devoid\n{3}{G}: Create a 0/1 colorless Eldrazi Spawn creature token with "Sacrifice this token: Add {C}."',
      },
    };
    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    Object.assign(game.state, {
      phase: 'precombatMain',
      step: 'MAIN1',
      turnPlayer: 'p1',
      activePlayer: 'p1',
      priority: 'p1',
      players: [{ id: 'p1', name: 'P1', life: 40 }],
      battlefield: [drone],
      stack: [],
      manaPool: { p1: { white: 0, blue: 0, black: 0, red: 0, green: 1, colorless: 3 } },
      zones: { p1: { hand: [], graveyard: [], exile: [], library: [] } },
    });
    games.set(gameId, game);
    registerInteractionHandlers(io, socket);

    await handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_drone',
      abilityId: 'card_drone-ability-0',
    });

    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    expect((game.state.stack || []).length).toBe(1);
    expect(String(game.state.stack[0]?.description || '')).toMatch(/eldrazi spawn/i);
  });

  it('Sorin, Vengeful Bloodlord: generic abilityId routes −X loyalty ability to X_VALUE_SELECTION and continuePlaneswalkerAbilityAfterChosenX filters by xValue', async () => {
    const gameId = 'am66_w2_sorin_minus_x';
    cleanupGameIds.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { io } = createMockIo();
    const { socket, handlers, emitted } = createMockSocket('p1', gameId);
    io.sockets.sockets.set(socket.id, socket);

    const sorin = {
      id: 'perm_sorin',
      controller: 'p1',
      owner: 'p1',
      tapped: false,
      summoningSickness: false,
      loyalty: 4,
      counters: { loyalty: 4 },
      card: {
        id: 'card_sorin',
        name: 'Sorin, Vengeful Bloodlord',
        type_line: 'Legendary Planeswalker — Sorin',
        oracle_text:
          'As long as it\'s your turn, creatures and planeswalkers you control have lifelink.\n+2: Sorin, Vengeful Bloodlord deals 1 damage to target player or planeswalker.\n−X: Return target creature card with mana value X from your graveyard to the battlefield. That creature is a Vampire in addition to its other types.',
      },
    };
    const gyBear = { id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', mana_cost: '{1}{G}', cmc: 2 };
    const gyGiant = { id: 'gy_giant', name: 'Hill Giant', type_line: 'Creature — Giant', mana_cost: '{3}{R}', cmc: 4 };

    createGameIfNotExists(gameId, 'commander', 40);
    const game = ensureGame(gameId)!;
    Object.assign(game.state, {
      phase: 'precombatMain',
      step: 'MAIN1',
      turnPlayer: 'p1',
      activePlayer: 'p1',
      priority: 'p1',
      players: [{ id: 'p1', name: 'P1', life: 40 }],
      battlefield: [sorin],
      stack: [],
      manaPool: { p1: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 } },
      zones: { p1: { hand: [], graveyard: [gyBear, gyGiant], exile: [], library: [] } },
    });
    games.set(gameId, game);
    registerInteractionHandlers(io, socket);

    await handlers['activateBattlefieldAbility']({
      gameId,
      permanentId: 'perm_sorin',
      abilityId: 'card_sorin-ability-1',
    });

    expect(emitted.filter((e) => e.event === 'error')).toEqual([]);
    const steps = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any);
    const xStep = steps.find((s: any) => s.type === ResolutionStepType.X_VALUE_SELECTION && s.planeswalkerLoyaltyX === true) as any;
    expect(xStep).toBeDefined();
    expect(xStep.minValue).toBe(2);
    expect(xStep.maxValue).toBe(4);

    // Clear X step and resume with xValue=2: only Grizzly Bears (MV 2) should be offered, not Hill Giant (MV 4)
    ResolutionQueueManager.removeQueue(gameId);
    const continued = continuePlaneswalkerAbilityAfterChosenX({
      io,
      game,
      gameId,
      playerId: 'p1' as any,
      permanentId: 'perm_sorin',
      cardName: 'Sorin, Vengeful Bloodlord',
      abilityIndex: 1,
      abilityText: xStep.planeswalkerAbility.abilityText,
      isMinusX: true,
      xValue: 2,
    });
    expect(continued).toBe(true);
    const targetSteps = ResolutionQueueManager.getStepsForPlayer(gameId, 'p1' as any);
    const targetStep = targetSteps.find((s: any) => s.type === ResolutionStepType.TARGET_SELECTION) as any;
    expect(targetStep).toBeDefined();
    const ids = (targetStep.validTargets || []).map((t: any) => t.id);
    expect(ids).toEqual(['gy_bear']);
  });

  it('Weight of Conscience: AI tap_untap_target chooses two creatures that share a creature type', async () => {
    const gameId = 'am66_w2_weight_of_conscience';
    cleanupGameIds.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const { io } = createMockIo();
    const beast = { id: 'p_beast', controller: 'p1', tapped: false, card: { name: 'Baloth', type_line: 'Creature — Beast' } };
    const soldier = { id: 'p_hum1', controller: 'p1', tapped: false, card: { name: 'Squire', type_line: 'Creature — Human Soldier' } };
    const wizard = { id: 'p_hum2', controller: 'p1', tapped: false, card: { name: 'Prodigal Sorcerer', type_line: 'Creature — Human Wizard' } };

    const game: any = {
      gameId,
      seq: 1,
      bumpSeq: () => { game.seq += 1; },
      state: {
        players: [{ id: 'p1', name: 'P1', life: 40 }],
        battlefield: [beast, soldier, wizard],
        stack: [],
        zones: { p1: { hand: [], graveyard: [], exile: [], library: [] } },
      },
    };
    const step = ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.TAP_UNTAP_TARGET,
      playerId: 'p1' as any,
      sourceId: 'perm_weight',
      sourceName: 'Weight of Conscience',
      description: 'Tap two untapped creatures you control that share a creature type',
      mandatory: true,
      action: 'tap',
      targetCount: 2,
      tapCreaturesCost: true,
      tapCostShareCreatureType: true,
      targetFilter: { controller: 'you', tapStatus: 'untapped', types: ['creature'] },
    } as any);

    let capturedResponse: any = null;
    const origComplete = ResolutionQueueManager.completeStep.bind(ResolutionQueueManager);
    const orig = (ResolutionQueueManager as any).completeStep;
    (ResolutionQueueManager as any).completeStep = (gid: string, sid: string, resp: any) => {
      capturedResponse = resp;
      return false; // capture response without invoking side-effect persistence
    };
    try {
      await handleAIResolutionPaymentAndTargetSteps(
        io,
        gameId,
        game,
        'p1' as any,
        step,
        (selections: any, cancelled = false) => ({ stepId: step.id, playerId: 'p1', selections, cancelled }),
      );
    } finally {
      (ResolutionQueueManager as any).completeStep = orig;
      void origComplete;
    }

    expect(capturedResponse).toBeTruthy();
    expect(capturedResponse.cancelled).toBe(false);
    expect(capturedResponse.selections?.targetIds).toEqual(['p_hum1', 'p_hum2']);
  });
});
