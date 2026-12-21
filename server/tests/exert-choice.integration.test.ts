import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src/index.js';
import GameManager from '../src/GameManager.js';
import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { registerCombatHandlers } from '../src/socket/combat.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame } from '../src/socket/util.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

async function resetGame(gameId: string) {
  ResolutionQueueManager.removeQueue(gameId);
  GameManager.deleteGame(gameId);
  games.delete(gameId as any);
  await deleteGame(gameId);
}

function createNoopIo() {
  return {
    to: (_room: string) => ({
      emit: (_event: string, _payload: any) => undefined,
    }),
    emit: (_event: string, _payload: any) => undefined,
  } as any;
}

function createMockIo(emitted: Array<{ room?: string; event: string; payload: any }>, sockets: any[] = []) {
  return {
    to: (room: string) => ({
      emit: (event: string, payload: any) => emitted.push({ room, event, payload }),
    }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: {
      sockets: new Map(sockets.map((socket, index) => [`s_${index}`, socket])),
    },
  } as any;
}

function createMockSocket(playerId: string, emitted: Array<{ room?: string; event: string; payload: any }>, gameId: string) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { playerId, spectator: false, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => {
      handlers[event] = handler;
    },
    emit: (event: string, payload: any) => {
      emitted.push({ event, payload });
    },
  } as any;
  return { socket, handlers };
}

function seedCombatGame(gameId: string, attackerId: string, defenderId: string) {
  createGameIfNotExists(gameId, 'commander', 40);
  const game = ensureGame(gameId);
  if (!game) throw new Error('ensureGame returned undefined');

  (game as any).gameId = gameId;
  (game.state as any).players = [
    { id: attackerId, name: 'Attacker', spectator: false, life: 40 },
    { id: defenderId, name: 'Defender', spectator: false, life: 40 },
  ];
  (game.state as any).life = { [attackerId]: 40, [defenderId]: 40 };
  (game.state as any).turnPlayer = attackerId;
  (game.state as any).activePlayer = attackerId;
  (game.state as any).priority = attackerId;
  (game.state as any).phase = 'combat';
  (game.state as any).step = 'declareAttackers';
  (game.state as any).turn = 1;
  (game.state as any).turnNumber = 1;
  (game.state as any).stack = [];
  (game.state as any).battlefield = [];
  (game.state as any).extraCombats = [];
  (game.state as any).zones = {
    [attackerId]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
    [defenderId]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
  };

  return game;
}

function createAttacker(id: string, controller: string, name: string, oracleText: string, power: number, toughness: number) {
  return {
    id,
    controller,
    owner: controller,
    tapped: false,
    summoningSickness: false,
    counters: {},
    basePower: power,
    baseToughness: toughness,
    card: {
      id: `${id}_card`,
      name,
      type_line: 'Creature - Warrior',
      oracle_text: oracleText,
      power: String(power),
      toughness: String(toughness),
    },
  };
}

function createCreatureCard(id: string, name: string, power = 6, toughness = 6) {
  return {
    id,
    name,
    type_line: 'Creature - Beast',
    oracle_text: '',
    power: String(power),
    toughness: String(toughness),
  };
}

function findExertStep(gameId: string, playerId: PlayerID) {
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const activeStep = queue?.activeStep;
  if (
    activeStep &&
    String(activeStep?.playerId || '') === String(playerId) &&
    activeStep?.type === ResolutionStepType.OPTION_CHOICE &&
    activeStep?.exertChoice === true
  ) {
    return activeStep;
  }

  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).find(
    (entry: any) => entry?.type === ResolutionStepType.OPTION_CHOICE && entry?.exertChoice === true,
  );
}

function findTargetSelectionStep(gameId: string, playerId: PlayerID, predicate?: (entry: any) => boolean) {
  const matches = (entry: any) =>
    entry?.type === ResolutionStepType.TARGET_SELECTION &&
    (predicate ? predicate(entry) : true);
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const activeStep = queue?.activeStep;
  if (
    activeStep &&
    String(activeStep?.playerId || '') === String(playerId) &&
    matches(activeStep)
  ) {
    return activeStep;
  }

  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).find(matches);
}

function findOptionChoiceStep(gameId: string, playerId: PlayerID, predicate?: (entry: any) => boolean) {
  const matches = (entry: any) =>
    entry?.type === ResolutionStepType.OPTION_CHOICE &&
    (predicate ? predicate(entry) : true);
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const activeStep = queue?.activeStep;
  if (
    activeStep &&
    String(activeStep?.playerId || '') === String(playerId) &&
    matches(activeStep)
  ) {
    return activeStep;
  }

  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).find(matches);
}

function findDiscardSelectionStep(gameId: string, playerId: PlayerID, predicate?: (entry: any) => boolean) {
  const matches = (entry: any) =>
    entry?.type === ResolutionStepType.DISCARD_SELECTION &&
    (predicate ? predicate(entry) : true);
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const activeStep = queue?.activeStep;
  if (
    activeStep &&
    String(activeStep?.playerId || '') === String(playerId) &&
    matches(activeStep)
  ) {
    return activeStep;
  }

  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).find(matches);
}

function findLibrarySearchStep(gameId: string, playerId: PlayerID, predicate?: (entry: any) => boolean) {
  const matches = (entry: any) =>
    entry?.type === ResolutionStepType.LIBRARY_SEARCH &&
    (predicate ? predicate(entry) : true);
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const activeStep = queue?.activeStep;
  if (
    activeStep &&
    String(activeStep?.playerId || '') === String(playerId) &&
    matches(activeStep)
  ) {
    return activeStep;
  }

  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).find(matches);
}

function findGraveyardSelectionStep(gameId: string, playerId: PlayerID, predicate?: (entry: any) => boolean) {
  const matches = (entry: any) =>
    entry?.type === ResolutionStepType.GRAVEYARD_SELECTION &&
    (predicate ? predicate(entry) : true);
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  const activeStep = queue?.activeStep;
  if (
    activeStep &&
    String(activeStep?.playerId || '') === String(playerId) &&
    matches(activeStep)
  ) {
    return activeStep;
  }

  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).find(matches);
}

describe('supported exert attack automation (integration)', () => {
  const trackedGameIds = new Set<string>();
  const createGameId = () => `exert_choice_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    await initDb();
    initializePriorityResolutionHandler(createNoopIo() as any);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  beforeEach(async () => {
    for (const gameId of trackedGameIds) {
      await resetGame(gameId);
    }
    trackedGameIds.clear();
  });

  afterEach(async () => {
    for (const gameId of trackedGameIds) {
      await resetGame(gameId);
    }
    trackedGameIds.clear();
  });

  it('queues Combat Celebrant exert as an option choice and does not grant the extra combat unless the player exerts it', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'combat_celebrant',
        attackerId,
        'Combat Celebrant',
        "If this creature hasn't been exerted this turn, you may exert it as it attacks. When you do, untap all other creatures you control and after this phase, there is an additional combat phase. (An exerted creature won't untap during your next untap step.)",
        4,
        1,
      ),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'combat_celebrant', targetPlayerId: defenderId }],
    });

    expect(((game.state as any).stack || []).length).toBe(0);
    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();
    expect((step.options || []).map((entry: any) => entry.id)).toEqual(['exert', 'normal']);
    expect((game.state as any).extraCombats || []).toHaveLength(0);

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'normal',
    });

    expect(((game.state as any).stack || []).length).toBe(0);
    expect((game.state as any).extraCombats || []).toHaveLength(0);
    expect((game.state as any).battlefield[0].doesntUntapNextTurn).toBeUndefined();
    expect(
      getEvents(gameId).some((event: any) => event?.type === 'pushTriggeredAbility' && event?.payload?.triggerType === 'exert'),
    ).toBe(false);
  });

  it('queues Combat Celebrant exert as an option choice during controlled attackers', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const controllerId = 'p1' as PlayerID;
    const attackerId = 'p2' as PlayerID;
    const defenderId = 'p3' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).players = [
      { id: controllerId, name: 'Controller', spectator: false, life: 40 },
      { id: attackerId, name: 'Attacker', spectator: false, life: 40 },
      { id: defenderId, name: 'Defender', spectator: false, life: 40 },
    ];
    (game.state as any).life = { [controllerId]: 40, [attackerId]: 40, [defenderId]: 40 };
    (game.state as any).zones = {
      [controllerId]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
      [attackerId]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
      [defenderId]: { hand: [], handCount: 0, graveyard: [], graveyardCount: 0, exile: [], exileCount: 0, library: [], libraryCount: 0 },
    };

    (game.state as any).battlefield = [
      createAttacker(
        'controlled_combat_celebrant',
        attackerId,
        'Combat Celebrant',
        "If this creature hasn't been exerted this turn, you may exert it as it attacks. When you do, untap all other creatures you control and after this phase, there is an additional combat phase. (An exerted creature won't untap during your next untap step.)",
        4,
        1,
      ),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: controllerSocket, handlers: controllerHandlers } = createMockSocket(controllerId, emitted, gameId);
    const { socket: attackerSocket } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [controllerSocket, attackerSocket, defenderSocket]);
    registerCombatHandlers(io as any, controllerSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await controllerHandlers.applyCombatControl({
      gameId,
      sourceId: 'master_warcraft',
      sourceName: 'Master Warcraft',
      controlsAttackers: true,
      controlsBlockers: false,
    });

    await controllerHandlers.declareControlledAttackers({
      gameId,
      attackers: [{ creatureId: 'controlled_combat_celebrant', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, controllerId) as any;
    expect(step).toBeDefined();
    expect((step.options || []).map((entry: any) => entry.id)).toEqual(['exert', 'normal']);
    expect((step as any).exertAttackerId).toBe('controlled_combat_celebrant');
  });

  it('exerting Champion of Rhonas marks the attacker and pushes a reflexive trigger that resolves into the IR hand-to-battlefield choice flow', async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).zones[attackerId].hand = [createCreatureCard('hand_beast', 'Hand Beast')];
    (game.state as any).zones[attackerId].handCount = 1;
    (game.state as any).battlefield = [
      createAttacker(
        'champion_of_rhonas',
        attackerId,
        'Champion of Rhonas',
        "You may exert this creature as it attacks. When you do, you may put a creature card from your hand onto the battlefield. (An exerted creature won't untap during your next untap step.)",
        3,
        3,
      ),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'champion_of_rhonas', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();
    expect(((game.state as any).stack || []).length).toBe(0);

    const eventStart = getEvents(gameId).length;
    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'exert',
    });

    const champion = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'champion_of_rhonas');
    expect(champion?.doesntUntapNextTurn).toBe(true);
    expect(champion?.exertedThisTurn).toBe(true);

    const stack = ((game.state as any).stack || []) as any[];
    expect(stack).toHaveLength(1);
    expect(String(stack[0]?.description || '')).toContain('put a creature card from your hand onto the battlefield');

    const events = getEvents(gameId).slice(eventStart);
    expect(events.some((event: any) => event?.type === 'exertChoice' && event?.payload?.attackerId === 'champion_of_rhonas')).toBe(true);
    expect(events.some((event: any) => event?.type === 'pushTriggeredAbility' && event?.payload?.triggerType === 'exert')).toBe(true);

    const triggerEvent = [...events].reverse().find(
      (event: any) => event?.type === 'pushTriggeredAbility' && event?.payload?.triggerType === 'exert'
    ) as any;
    expect(triggerEvent?.payload).toMatchObject({
      sourceId: 'champion_of_rhonas',
      permanentId: 'champion_of_rhonas',
      sourceName: 'Champion of Rhonas',
      triggerType: 'exert',
    });

    (game.state as any).stack = [];
    game.applyEvent({ type: 'pushTriggeredAbility', ...(triggerEvent?.payload || {}) } as any);

    const replayedTrigger = (((game.state as any).stack || []) as any[])[0] as any;
    expect(replayedTrigger).toEqual(expect.objectContaining({
      source: 'champion_of_rhonas',
      sourceName: 'Champion of Rhonas',
      triggerType: 'exert',
    }));

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    let pendingSteps = ResolutionQueueManager.getStepsForPlayer(gameId, attackerId);
    const optionalYesNoStep = pendingSteps.find(
      (entry: any) =>
        entry?.type === ResolutionStepType.OPTION_CHOICE
        && /you may:/i.test(String(entry?.description || '')),
    ) as any;
    if (optionalYesNoStep) {
      expect(String(optionalYesNoStep.description || '')).toMatch(/put a creature card from your hand onto the battlefield/i);
      await attackerHandlers.submitResolutionResponse({
        gameId,
        stepId: String(optionalYesNoStep.id),
        selections: ['yes'],
      });

      const stackAfterYes = ((game.state as any).stack || []) as any[];
      if (stackAfterYes.length > 0) {
        game.applyEvent({ type: 'resolveTopOfStack' } as any);
      }
      pendingSteps = ResolutionQueueManager.getStepsForPlayer(gameId, attackerId);
    }

    const librarySearchStep = pendingSteps.find(
      (entry: any) => entry?.type === ResolutionStepType.LIBRARY_SEARCH && entry?.destination === 'battlefield',
    ) as any;
    expect(librarySearchStep).toBeDefined();
    expect((librarySearchStep.availableCards || []).some((card: any) => card?.id === 'hand_beast')).toBe(true);

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(librarySearchStep.id),
      selections: ['hand_beast'],
    });

    expect(((game.state as any).battlefield || []).some((perm: any) => perm?.card?.id === 'hand_beast')).toBe(true);
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '0';
  });

  it('replays exertChoice state and the persisted reflexive trigger deterministically', () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'combat_celebrant',
        attackerId,
        'Combat Celebrant',
        "If this creature hasn't been exerted this turn, you may exert it as it attacks. When you do, untap all other creatures you control and after this phase, there is an additional combat phase. (An exerted creature won't untap during your next untap step.)",
        4,
        1,
      ),
    ];
    (game.state as any).battlefield[0].attacking = defenderId;

    game.applyEvent({
      type: 'exertChoice',
      playerId: attackerId,
      attackerId: 'combat_celebrant',
    } as any);

    const attacker = ((game.state as any).battlefield || [])[0] as any;
    expect(attacker.doesntUntapNextTurn).toBe(true);
    expect(attacker.exertedThisTurn).toBe(true);

    game.applyEvent({
      type: 'pushTriggeredAbility',
      triggerId: 'exert_trigger_replay',
      sourceId: 'combat_celebrant',
      permanentId: 'combat_celebrant',
      sourceName: 'Combat Celebrant',
      controllerId: attackerId,
      description: 'untap all other creatures you control and after this phase, there is an additional combat phase',
      triggerType: 'exert',
      effect: 'untap all other creatures you control and after this phase, there is an additional combat phase',
      mandatory: true,
      card: { ...attacker.card },
    } as any);

    expect(((game.state as any).extraCombats || []).length).toBe(0);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    expect(((game.state as any).extraCombats || []).length).toBe(1);
    expect(((game.state as any).extraCombats || [])[0]?.source).toBe('Combat Celebrant');
  });

  it('supports self-buff exert rewards like Glory-Bound Initiate through the same exert queue path', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'glory_bound_initiate',
        attackerId,
        'Glory-Bound Initiate',
        "You may exert this creature as it attacks. When you do, it gets +1/+3 and gains lifelink until end of turn. (An exerted creature won't untap during your next untap step.)",
        3,
        1,
      ),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'glory_bound_initiate', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[]).length).toBe(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const initiate = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'glory_bound_initiate') as any;
    expect(Array.isArray(initiate?.temporaryPTMods)).toBe(true);
    expect(initiate.temporaryPTMods).toEqual([
      expect.objectContaining({ power: 1, toughness: 3, expiresAt: 'end_of_turn' }),
    ]);
    expect(Array.isArray(initiate?.temporaryAbilities)).toBe(true);
    expect(initiate.temporaryAbilities).toEqual([
      expect.objectContaining({ ability: 'lifelink', expiresAt: 'end_of_turn' }),
    ]);
  });

  it('supports named self-reference exert rewards like Anep, Vizier of Hazoret by exiling the top two cards and marking them playable through your next turn', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'anep_vizier_of_hazoret',
        attackerId,
        'Anep, Vizier of Hazoret',
        "Trample\nYou may exert Anep as it attacks. When you do, exile the top two cards of your library. Until the end of your next turn, you may play those cards. (An exerted creature won't untap during your next untap step.)",
        4,
        2,
      ),
    ];
    (game.state as any).battlefield[0].card.type_line = 'Legendary Creature - Jackal Warrior';
    (game.state as any).zones[attackerId].library = [
      { id: 'anep_top_land', name: 'Mountain', type_line: 'Basic Land - Mountain', oracle_text: '', colors: [] },
      { id: 'anep_top_spell', name: 'Anep Top Spell', type_line: 'Sorcery', oracle_text: '', colors: ['R'] },
    ];
    (game.state as any).zones[attackerId].libraryCount = 2;
    (game as any).libraries.set(attackerId, (game.state as any).zones[attackerId].library);
    (game as any).libraries.set(defenderId, []);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'anep_vizier_of_hazoret', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'exert',
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toEqual(expect.objectContaining({
      source: 'anep_vizier_of_hazoret',
      sourceName: 'Anep, Vizier of Hazoret',
      effect: 'exile the top two cards of your library. Until the end of your next turn, you may play those cards.',
    }));

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    // "Until the end of your next turn" in a 2-player game: turn 1 (you) -> 2 (opponent) -> 3 (your next turn).
    // Issue #124 fixed the 2-player stamp from +1 to +2 so impulse play no longer expires before your next turn.
    const anep = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'anep_vizier_of_hazoret') as any;
    const attackerZones = (game.state as any).zones[attackerId] as any;
    const exiledIds = (attackerZones.exile || []).map((card: any) => card.id);
    const pendingImpulse = ((game.state as any).pendingImpulseDraws?.[attackerId] || []) as any[];
    expect(anep?.doesntUntapNextTurn).toBe(true);
    expect(anep?.exertedThisTurn).toBe(true);
    expect(exiledIds).toEqual(['anep_top_land', 'anep_top_spell']);
    expect(attackerZones.exileCount).toBe(2);
    expect(attackerZones.libraryCount).toBe(0);
    expect((game.state as any).playableFromExile?.[attackerId]?.anep_top_land).toBe(3);
    expect((game.state as any).playableFromExile?.[attackerId]?.anep_top_spell).toBe(3);
    expect(attackerZones.exile).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'anep_top_land', canBePlayedBy: attackerId, playableUntilTurn: 3 }),
      expect.objectContaining({ id: 'anep_top_spell', canBePlayedBy: attackerId, playableUntilTurn: 3 }),
    ]));
    expect(pendingImpulse).toEqual(expect.arrayContaining([
      expect.objectContaining({ cardId: 'anep_top_land', playableUntilTurn: 3 }),
      expect.objectContaining({ cardId: 'anep_top_spell', playableUntilTurn: 3 }),
    ]));
  });

  it('supports pronoun-based exert rewards like Themberchaud by granting flying until end of turn', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'themberchaud',
        attackerId,
        'Themberchaud',
        "Trample\nWhen Themberchaud enters, he deals X damage to each other creature without flying and each player, where X is the number of Mountains you control.\nYou may exert Themberchaud as he attacks. When you do, he gains flying until end of turn. (An exerted creature won't untap during your next untap step.)",
        5,
        5,
      ),
    ];
    (game.state as any).battlefield[0].card.type_line = 'Legendary Creature - Dragon';

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'themberchaud', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'exert',
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toEqual(expect.objectContaining({
      source: 'themberchaud',
      sourceName: 'Themberchaud',
      effect: 'he gains flying until end of turn.',
    }));

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const themberchaud = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'themberchaud') as any;
    expect(themberchaud?.doesntUntapNextTurn).toBe(true);
    expect(themberchaud?.exertedThisTurn).toBe(true);
    expect(themberchaud?.temporaryAbilities).toEqual([
      expect.objectContaining({ ability: 'flying', expiresAt: 'end_of_turn' }),
    ]);
  });

  it('allows plain attack-time exert and fires whenever-you-exert watchers like Trueheart Twins', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'trueheart_twins',
        attackerId,
        'Trueheart Twins',
        "You may exert this creature as it attacks. (It won't untap during your next untap step.)\nWhenever you exert a creature, creatures you control get +1/+0 until end of turn.",
        4,
        4,
      ),
      createAttacker(
        'supporting_ally',
        attackerId,
        'Supporting Ally',
        '',
        2,
        2,
      ),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'trueheart_twins', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'exert',
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toEqual(expect.objectContaining({
      source: 'trueheart_twins',
      permanentId: 'trueheart_twins',
      sourceName: 'Trueheart Twins',
      effect: 'creatures you control get +1/+0 until end of turn.',
    }));

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const twins = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'trueheart_twins') as any;
    const ally = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'supporting_ally') as any;
    expect(twins.doesntUntapNextTurn).toBe(true);
    expect(twins.exertedThisTurn).toBe(true);
    expect(twins.temporaryPTMods).toEqual([
      expect.objectContaining({ power: 1, toughness: 0, expiresAt: 'end_of_turn' }),
    ]);
    expect(ally.temporaryPTMods).toEqual([
      expect.objectContaining({ power: 1, toughness: 0, expiresAt: 'end_of_turn' }),
    ]);
  });

  it('fires damage-and-life whenever-you-exert watchers like Resolute Survivors', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'resolute_survivors',
        attackerId,
        'Resolute Survivors',
        "You may exert this creature as it attacks. (It won't untap during your next untap step.)\nWhenever you exert a creature, this creature deals 1 damage to each opponent and you gain 1 life.",
        3,
        3,
      ),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'resolute_survivors', targetPlayerId: defenderId }],
    });

    const step = findExertStep(gameId, attackerId) as any;
    expect(step).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(step.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    expect((game.state as any).life[attackerId]).toBe(41);
    expect((game.state as any).life[defenderId]).toBe(39);
  });

  it('queues target selection for whenever-you-exert watchers like Vizier of the True and restricts targets to opposing creatures', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'vizier_of_the_true',
        attackerId,
        'Vizier of the True',
        "You may exert this creature as it attacks. (It won't untap during your next untap step.)\nWhenever you exert a creature, tap target creature an opponent controls.",
        3,
        2,
      ),
      createAttacker('friendly_ally', attackerId, 'Friendly Ally', '', 2, 2),
      createAttacker('defender_wall', defenderId, 'Defender Wall', '', 0, 4),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'vizier_of_the_true', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toEqual(expect.objectContaining({
      source: 'vizier_of_the_true',
      permanentId: 'vizier_of_the_true',
      sourceName: 'Vizier of the True',
      effect: 'tap target creature an opponent controls.',
    }));

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const targetStep = findTargetSelectionStep(gameId, attackerId, (entry: any) => entry?.targetedTriggeredAbility === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).toContain('defender_wall');
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).not.toContain('friendly_ally');
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).not.toContain('vizier_of_the_true');

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(targetStep.id),
      selections: ['defender_wall'],
    });

    const battlefield = (((game.state as any).battlefield || []) as any[]);
    const vizier = battlefield.find((permanent: any) => permanent?.id === 'vizier_of_the_true') as any;
    const ally = battlefield.find((permanent: any) => permanent?.id === 'friendly_ally') as any;
    const target = battlefield.find((permanent: any) => permanent?.id === 'defender_wall') as any;
    expect(vizier?.doesntUntapNextTurn).toBe(true);
    expect(vizier?.exertedThisTurn).toBe(true);
    expect(target?.tapped).toBe(true);
    expect(ally?.tapped).toBe(false);
  });

  it('queues discard-then-draw prompts for whenever-you-exert watchers like Battlefield Scavenger', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'battlefield_scavenger',
        attackerId,
        'Battlefield Scavenger',
        "You may exert this creature as it attacks. (It won't untap during your next untap step.)\nWhenever you exert a creature, you may discard a card. If you do, draw a card.",
        2,
        2,
      ),
    ];
    (game.state as any).zones[attackerId].hand = [
      { id: 'discard_spell', name: 'Discard Spell', type_line: 'Sorcery', oracle_text: '' },
      { id: 'keep_spell', name: 'Keep Spell', type_line: 'Instant', oracle_text: '' },
    ];
    (game.state as any).zones[attackerId].handCount = 2;
    (game.state as any).zones[attackerId].library = [
      { id: 'draw_spell', name: 'Draw Spell', type_line: 'Creature - Beast', oracle_text: '', power: '2', toughness: '2' },
    ];
    (game.state as any).zones[attackerId].libraryCount = 1;
    (game as any).libraries.set(attackerId, (game.state as any).zones[attackerId].library);
    (game as any).libraries.set(defenderId, []);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'battlefield_scavenger', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    // Newer spec: CR 603.12 “If you do” is a reflexive discard prompt, not the
    // older planeswalker optionalDiscardThenDrawChoice helper.
    const discardChoiceStep = findOptionChoiceStep(gameId, attackerId, (entry: any) => entry?.reflexiveDiscardWhenYouDo === true) as any;
    expect(discardChoiceStep).toBeDefined();
    expect(discardChoiceStep).toMatchObject({
      sourceName: 'Battlefield Scavenger',
      reflexiveDiscardWhenYouDo: true,
      reflexiveDiscardWhenYouDoCount: 1,
    });
    expect((discardChoiceStep.options || []).map((option: any) => option.id)).toEqual(['discard', 'decline']);

    const promptEvent = [...getEvents(gameId)].reverse().find((event: any) =>
      event.type === 'resolveTopOfStackPrompt' &&
      event.payload?.queuedResolutionStep?.reflexiveDiscardWhenYouDo === true
    ) as any;
    expect(promptEvent).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(discardChoiceStep.id),
      selections: 'discard',
    });

    const discardStep = findDiscardSelectionStep(gameId, attackerId, (entry: any) => entry?.sourceName === 'Battlefield Scavenger') as any;
    expect(discardStep).toBeDefined();
    expect(discardStep?.reflexiveDiscardWhenYouDo).toBe(true);
    expect((discardStep.hand || []).map((card: any) => card.id)).toEqual(['discard_spell', 'keep_spell']);

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(discardStep.id),
      selections: ['discard_spell'],
    });

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const attackerZones = (game.state as any).zones[attackerId] as any;
    expect((attackerZones.hand || []).map((card: any) => card.id)).toEqual(['keep_spell', 'draw_spell']);
    expect((attackerZones.graveyard || []).map((card: any) => card.id)).toContain('discard_spell');
    expect(attackerZones.handCount).toBe(2);
    expect(attackerZones.libraryCount).toBe(0);
  });

  it('queues reveal-until-equipment searches for whenever-you-exert watchers like Rohirrim Chargers and attaches the found Equipment to the exerted creature', async () => {
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    delete process.env.ORACLE_IR_TRIGGER_LEGACY;
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'rohirrim_chargers',
        attackerId,
        'Rohirrim Chargers',
        "You may exert this creature as it attacks. (It won't untap during your next untap step.)\nWhenever you exert a creature, reveal cards from the top of your library until you reveal an Equipment card. Put that card onto the battlefield attached to that creature, then put the rest on the bottom of your library in a random order.",
        4,
        4,
      ),
    ];
    (game.state as any).zones[attackerId].library = [
      { id: 'miss_before', name: 'Miss Before', type_line: 'Creature - Human', oracle_text: '', power: '2', toughness: '2' },
      { id: 'equipment_hit', name: 'Equipment Hit', type_line: 'Artifact - Equipment', oracle_text: 'Equipped creature gets +2/+0.' },
      { id: 'miss_after', name: 'Miss After', type_line: 'Instant', oracle_text: '' },
    ];
    (game.state as any).zones[attackerId].libraryCount = 3;
    (game as any).libraries.set(attackerId, (game.state as any).zones[attackerId].library);
    (game as any).libraries.set(defenderId, []);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'rohirrim_chargers', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toEqual(expect.objectContaining({
      source: 'rohirrim_chargers',
      sourceName: 'Rohirrim Chargers',
      effect: 'reveal cards from the top of your library until you reveal an Equipment card. Put that card onto the battlefield attached to that creature, then put the rest on the bottom of your library in a random order.',
      effectData: expect.objectContaining({
        exertedPermanentId: 'rohirrim_chargers',
        exertedPermanentName: 'Rohirrim Chargers',
        exertedPermanentSnapshot: expect.objectContaining({ id: 'rohirrim_chargers' }),
      }),
    }));

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const searchStep = findLibrarySearchStep(gameId, attackerId, (entry: any) => entry?.sourceName === 'Rohirrim Chargers') as any;
    expect(searchStep).toBeDefined();
    expect(searchStep).toMatchObject({
      destination: 'battlefield',
      remainderDestination: 'bottom',
      attachSelectedEquipmentToPermanentId: 'rohirrim_chargers',
    });
    expect((searchStep.availableCards || []).map((entry: any) => entry.id)).toEqual(['equipment_hit']);
    expect((searchStep.nonSelectableCards || []).map((entry: any) => entry.id)).toEqual(['miss_before']);

    const promptEvent = [...getEvents(gameId)].reverse().find((event: any) =>
      event.type === 'resolveTopOfStackPrompt' &&
      event.payload?.queuedResolutionStep?.type === ResolutionStepType.LIBRARY_SEARCH &&
      event.payload?.queuedResolutionStep?.sourceName === 'Rohirrim Chargers'
    ) as any;
    expect(promptEvent).toBeDefined();
    expect(promptEvent.payload?.queuedResolutionStep?.attachSelectedEquipmentToPermanentId).toBe('rohirrim_chargers');

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(searchStep.id),
      selections: ['equipment_hit'],
    });

    const battlefield = (((game.state as any).battlefield || []) as any[]);
    const chargers = battlefield.find((permanent: any) => permanent?.id === 'rohirrim_chargers') as any;
    const equipment = battlefield.find((permanent: any) => permanent?.card?.id === 'equipment_hit') as any;
    expect(chargers?.doesntUntapNextTurn).toBe(true);
    expect(chargers?.exertedThisTurn).toBe(true);
    expect(equipment).toBeDefined();
    expect(equipment?.attachedTo).toBe('rohirrim_chargers');
    expect(chargers?.attachedEquipment || []).toContain(equipment.id);
    expect(chargers?.isEquipped).toBe(true);

    const resolvedSearchEvent = [...getEvents(gameId)].reverse().find((event: any) => event.type === 'librarySearchResolve') as any;
    expect(resolvedSearchEvent).toBeDefined();
    expect(resolvedSearchEvent.payload).toMatchObject({
      playerId: attackerId,
      sourceName: 'Rohirrim Chargers',
      destination: 'battlefield',
      selectedCardIds: ['equipment_hit'],
      createdPermanentIds: [equipment.id],
    });

    const equipEvent = [...getEvents(gameId)].reverse().find((event: any) => event.type === 'equipPermanent') as any;
    expect(equipEvent).toBeDefined();
    expect(equipEvent.payload).toEqual({
      playerId: attackerId,
      equipmentId: equipment.id,
      targetCreatureId: 'rohirrim_chargers',
    });

    const remainingLibraryIds = (((game.state as any).zones[attackerId] as any).library || []).map((card: any) => card.id).sort();
    expect(remainingLibraryIds).toEqual(['miss_after', 'miss_before']);
    expect((((game.state as any).zones[attackerId] as any).libraryCount)).toBe(2);
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '0';
  });

  it('queues target selection for target-based exert rewards like Ahn-Crop Crasher and persists the chosen target on the reflexive trigger', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'ahn_crop_crasher',
        attackerId,
        'Ahn-Crop Crasher',
        "You may exert this creature as it attacks. When you do, target creature can't block this turn. (An exerted creature won't untap during your next untap step.)",
        3,
        2,
      ),
      createAttacker('defender_wall', defenderId, 'Defender Wall', '', 0, 4),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'ahn_crop_crasher', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[]).length).toBe(0);

    const targetStep = findTargetSelectionStep(gameId, attackerId, (entry: any) => entry?.exertTargetChoice === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).toContain('defender_wall');

    const eventStart = getEvents(gameId).length;
    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(targetStep.id),
      selections: ['defender_wall'],
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]?.targets).toEqual(['defender_wall']);

    const events = getEvents(gameId).slice(eventStart);
    expect(events.some((event: any) =>
      event?.type === 'pushTriggeredAbility' &&
      event?.payload?.triggerType === 'exert' &&
      Array.isArray(event?.payload?.targets) &&
      event.payload.targets.includes('defender_wall'),
    )).toBe(true);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const blockedCreature = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'defender_wall') as any;
    expect(blockedCreature.temporaryAbilities).toEqual([
      expect.objectContaining({ ability: "can't block", expiresAt: 'end_of_turn' }),
    ]);

    (game.state as any).step = 'declareBlockers';
    const emitStart = emitted.length;
    await defenderHandlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'defender_wall', attackerId: 'ahn_crop_crasher' }],
    });

    const newEmits = emitted.slice(emitStart);
    expect(newEmits.some((entry) => entry.event === 'error' && entry.payload?.code === 'CANT_BLOCK')).toBe(true);
    const attacker = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'ahn_crop_crasher') as any;
    expect(attacker?.blockedBy).toBeUndefined();
  });

  it('supports untap-all-other exert rewards like Ahn-Crop Champion without untapping the exerted attacker itself', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'ahn_crop_champion',
        attackerId,
        'Ahn-Crop Champion',
        'You may exert this creature as it attacks. When you do, untap all other creatures you control. (An exerted creature won\'t untap during your next untap step.)',
        4,
        4,
      ),
      {
        ...createAttacker('support_creature', attackerId, 'Support Creature', '', 2, 2),
        tapped: true,
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'ahn_crop_champion', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = ((game.state as any).battlefield || []) as any[];
    const champion = battlefield.find((permanent: any) => permanent?.id === 'ahn_crop_champion') as any;
    const supportCreature = battlefield.find((permanent: any) => permanent?.id === 'support_creature') as any;

    expect(supportCreature?.tapped).toBe(false);
    expect(champion?.tapped).toBe(true);
  });

  it('supports draw-card exert rewards like Watchful Naga', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'watchful_naga',
        attackerId,
        'Watchful Naga',
        "You may exert this creature as it attacks. When you do, draw a card. (An exerted creature won't untap during your next untap step.)",
        2,
        2,
      ),
    ];
    (game.state as any).zones[attackerId].library = [
      createCreatureCard('watchful_draw', 'Watchful Draw', 1, 1),
    ];
    (game.state as any).zones[attackerId].libraryCount = 1;
    (game as any).libraries.set(attackerId, (game.state as any).zones[attackerId].library);
    (game as any).libraries.set(defenderId, []);

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'watchful_naga', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const attackerZones = (game.state as any).zones[attackerId] as any;
    expect((attackerZones.hand || []).map((card: any) => card?.id)).toContain('watchful_draw');
    expect(attackerZones.handCount).toBe(1);
    expect(attackerZones.libraryCount).toBe(0);
  });

  it('supports team-pump exert rewards like Tah-Crop Elite', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'tah_crop_elite',
        attackerId,
        'Tah-Crop Elite',
        "Flying\nYou may exert this creature as it attacks. When you do, creatures you control get +1/+1 until end of turn. (An exerted creature won't untap during your next untap step.)",
        2,
        2,
      ),
      createAttacker('ally_creature', attackerId, 'Ally Creature', '', 3, 3),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'tah_crop_elite', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const battlefield = ((game.state as any).battlefield || []) as any[];
    const elite = battlefield.find((permanent: any) => permanent?.id === 'tah_crop_elite') as any;
    const ally = battlefield.find((permanent: any) => permanent?.id === 'ally_creature') as any;

    expect(elite?.temporaryPTMods).toEqual([
      expect.objectContaining({ power: 1, toughness: 1, expiresAt: 'end_of_turn' }),
    ]);
    expect(ally?.temporaryPTMods).toEqual([
      expect.objectContaining({ power: 1, toughness: 1, expiresAt: 'end_of_turn' }),
    ]);
  });

  it('supports self-unblockable plus scry exert rewards like Clockwork Droid', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'clockwork_droid',
        attackerId,
        'Clockwork Droid',
        "You may exert this creature as it attacks. When you do, it can't be blocked this turn and you scry 1. (An exerted creature won't untap during your next untap step. To scry 1, look at the top card of your library. You may put that card on the bottom.)",
        3,
        1,
      ),
      createAttacker('defender_bear', defenderId, 'Defender Bear', '', 2, 2),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'clockwork_droid', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    const attackerLibrary = [
      { id: 'clockwork_lib_1', name: 'Island', zone: 'library' },
      { id: 'clockwork_lib_2', name: 'Forest', zone: 'library' },
    ];
    (game.state as any).zones[attackerId].library = attackerLibrary;
    (game.state as any).zones[attackerId].libraryCount = attackerLibrary.length;
    (game as any).libraries = new Map([[attackerId, attackerLibrary.map((card) => ({ ...card }))]]);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const droid = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'clockwork_droid') as any;
    expect(droid?.temporaryAbilities).toEqual([
      expect.objectContaining({ ability: "can't be blocked", expiresAt: 'end_of_turn' }),
    ]);
    const scrySteps = ResolutionQueueManager.getStepsForPlayer(gameId, attackerId).filter(
      (step: any) => step?.type === ResolutionStepType.SCRY,
    );
    expect(scrySteps.some((step: any) => step?.scryCount === 1)).toBe(true);

    (game.state as any).step = 'declareBlockers';
    const emitStart = emitted.length;
    await defenderHandlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'defender_bear', attackerId: 'clockwork_droid' }],
    });

    const blockEmits = emitted.slice(emitStart);
    expect(blockEmits.some((entry) => entry.event === 'error' && entry.payload?.code === 'CANT_BLOCK')).toBe(true);
    expect(droid?.blockedBy).toBeUndefined();
  });

  it('queues graveyard selection for Devoted Crop-Mate and binds the selected card onto the reflexive trigger', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'devoted_crop_mate',
        attackerId,
        'Devoted Crop-Mate',
        "You may exert this creature as it attacks. When you do, return target creature card with mana value 2 or less from your graveyard to the battlefield. (An exerted creature won't untap during your next untap step.)",
        3,
        2,
      ),
    ];
    (game.state as any).zones[attackerId].graveyard = [
      {
        id: 'cheap_return',
        name: 'Cheap Return',
        type_line: 'Creature - Cleric',
        oracle_text: '',
        mana_cost: '{1}{W}',
        cmc: 2,
        power: '2',
        toughness: '2',
      },
      {
        id: 'expensive_return',
        name: 'Expensive Return',
        type_line: 'Creature - Angel',
        oracle_text: '',
        mana_cost: '{3}{W}',
        cmc: 4,
        power: '4',
        toughness: '4',
      },
    ];
    (game.state as any).zones[attackerId].graveyardCount = 2;

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'devoted_crop_mate', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    const graveyardStep = findGraveyardSelectionStep(gameId, attackerId, (entry: any) => entry?.exertGraveyardTargetChoice === true) as any;
    expect(graveyardStep).toBeDefined();
    expect((graveyardStep.validTargets || []).map((entry: any) => entry.id)).toContain('cheap_return');
    expect((graveyardStep.validTargets || []).map((entry: any) => entry.id)).not.toContain('expensive_return');

    const eventStart = getEvents(gameId).length;
    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(graveyardStep.id),
      selections: ['cheap_return'],
    });

    const stack = (((game.state as any).stack || []) as any[]);
    expect(stack).toHaveLength(1);
    expect(stack[0]).toMatchObject({
      targets: ['cheap_return'],
      boundGraveyardCardId: 'cheap_return',
      boundGraveyardOwnerId: attackerId,
      preselectedTargetsPersisted: true,
    });

    const events = getEvents(gameId).slice(eventStart);
    expect(events.some((event: any) =>
      event?.type === 'pushTriggeredAbility' &&
      event?.payload?.triggerType === 'exert' &&
      event?.payload?.boundGraveyardCardId === 'cheap_return' &&
      event?.payload?.boundGraveyardOwnerId === attackerId,
    )).toBe(true);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const returnedPermanent = (((game.state as any).battlefield || []) as any[]).find(
      (permanent: any) => String(permanent?.card?.id || '') === 'cheap_return',
    ) as any;
    expect(returnedPermanent).toMatchObject({
      controller: attackerId,
      owner: attackerId,
    });
    expect(((game.state as any).zones[attackerId]?.graveyard || []).map((card: any) => card?.id)).toEqual(['expensive_return']);
  });

  it('filters non-Dragon targets for Glorybringer and applies the damage trigger to the chosen creature', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'glorybringer',
        attackerId,
        'Glorybringer',
        "You may exert this creature as it attacks. When you do, it deals 4 damage to target non-Dragon creature an opponent controls. (An exerted creature won't untap during your next untap step.)",
        4,
        4,
      ),
      {
        ...createAttacker('dragon_target', defenderId, 'Dragon Target', '', 4, 4),
        card: {
          id: 'dragon_target_card',
          name: 'Dragon Target',
          type_line: 'Creature - Dragon',
          oracle_text: '',
          power: '4',
          toughness: '4',
        },
      },
      createAttacker('beast_target', defenderId, 'Beast Target', '', 2, 2),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'glorybringer', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const targetStep = findTargetSelectionStep(gameId, attackerId, (entry: any) => entry?.targetedTriggeredAbility === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).toContain('beast_target');
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).not.toContain('dragon_target');

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(targetStep.id),
      selections: ['beast_target'],
    });

    const beastTarget = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'beast_target') as any;
    const dragonTarget = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'dragon_target') as any;
    // 4 damage to a 2/2: state-based actions put it into the graveyard before priority.
    expect(beastTarget).toBeUndefined();
    const defenderGraveyard = (((game.state as any).zones?.[defenderId]?.graveyard || []) as any[]);
    expect(defenderGraveyard.some((card: any) => card?.name === 'Beast Target' || card?.card?.name === 'Beast Target')).toBe(true);
    expect(dragonTarget?.damageMarked || 0).toBe(0);
  });

  it('prevents combat damage to Oketra\'s Avenger after the exert trigger resolves', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'oketras_avenger',
        attackerId,
        "Oketra's Avenger",
        "You may exert this creature as it attacks. When you do, prevent all combat damage that would be dealt to it this turn. (An exerted creature won't untap during your next untap step.)",
        3,
        1,
      ),
      createAttacker('large_blocker', defenderId, 'Large Blocker', '', 4, 4),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'oketras_avenger', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const avengerBeforeBlocks = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'oketras_avenger') as any;
    expect(avengerBeforeBlocks?.temporaryAbilities).toEqual([
      expect.objectContaining({
        ability: 'prevent all combat damage that would be dealt to this creature this turn',
        expiresAt: 'end_of_turn',
      }),
    ]);

    (game.state as any).step = 'declareBlockers';
    await defenderHandlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'large_blocker', attackerId: 'oketras_avenger' }],
    });

    game.applyEvent({ type: 'nextStep' } as any);

    const battlefield = ((game.state as any).battlefield || []) as any[];
    const avenger = battlefield.find((permanent: any) => permanent?.id === 'oketras_avenger') as any;
    const blocker = battlefield.find((permanent: any) => permanent?.id === 'large_blocker') as any;
    expect(Number(avenger?.markedDamage || 0)).toBe(0);
    expect(Number(blocker?.markedDamage || 0)).toBe(3);
    expect(avenger?.markedForDestruction).toBeUndefined();
  });

  it('prevents creatures with power 2 or less from blocking Rhonas\'s Stalwart after exerting', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'rhonas_stalwart',
        attackerId,
        "Rhonas's Stalwart",
        "You may exert this creature as it attacks. When you do, it can't be blocked by creatures with power 2 or less this turn. (An exerted creature won't untap during your next untap step.)",
        2,
        2,
      ),
      createAttacker('small_blocker', defenderId, 'Small Blocker', '', 2, 2),
      createAttacker('large_blocker', defenderId, 'Large Blocker', '', 3, 3),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket, handlers: defenderHandlers } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);
    registerCombatHandlers(io as any, defenderSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'rhonas_stalwart', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const attackerBeforeBlocks = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'rhonas_stalwart') as any;
    expect(attackerBeforeBlocks?.temporaryAbilities).toEqual([
      expect.objectContaining({ ability: "can't be blocked by creatures with power 2 or less this turn", expiresAt: 'end_of_turn' }),
    ]);

    (game.state as any).step = 'declareBlockers';
    const emitStart = emitted.length;
    await defenderHandlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'small_blocker', attackerId: 'rhonas_stalwart' }],
    });

    const failedBlockEmits = emitted.slice(emitStart);
    expect(failedBlockEmits.some((entry) => entry.event === 'error' && entry.payload?.code === 'CANT_BLOCK')).toBe(true);

    const emitStartSuccess = emitted.length;
    await defenderHandlers.declareBlockers({
      gameId,
      blockers: [{ blockerId: 'large_blocker', attackerId: 'rhonas_stalwart' }],
    });

    const successEmits = emitted.slice(emitStartSuccess);
    expect(successEmits.some((entry) => entry.event === 'error')).toBe(false);

    const attacker = ((game.state as any).battlefield || []).find((permanent: any) => permanent?.id === 'rhonas_stalwart') as any;
    expect(attacker?.blockedBy).toEqual(['large_blocker']);
  });

  it('supports Hydra Trainer exert pumps based on the total counters you control', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      {
        ...createAttacker(
          'hydra_trainer',
          attackerId,
          'Hydra Trainer',
          "You may exert this creature as it attacks. When you do, target creature gets +X/+X until end of turn, where X is the number of counters on permanents you control. (An exerted creature won't untap during your next untap step.)\n{2}{G}: Adapt 2. (If this creature has no +1/+1 counters on it, put two +1/+1 counters on it.)",
          1,
          1,
        ),
        counters: { '+1/+1': 2 },
      },
      createAttacker('counter_target', attackerId, 'Counter Target', '', 2, 2),
      {
        id: 'charge_relic',
        controller: attackerId,
        owner: attackerId,
        tapped: false,
        summoningSickness: false,
        counters: { charge: 1 },
        card: {
          id: 'charge_relic_card',
          name: 'Charge Relic',
          type_line: 'Artifact',
          oracle_text: '',
        },
      },
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'hydra_trainer', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const targetStep = findTargetSelectionStep(gameId, attackerId, (entry: any) => entry?.targetedTriggeredAbility === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).toEqual(
      expect.arrayContaining(['hydra_trainer', 'counter_target']),
    );

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(targetStep.id),
      selections: ['counter_target'],
    });

    const target = (((game.state as any).battlefield || []) as any[]).find((permanent: any) => permanent?.id === 'counter_target') as any;
    expect(target?.temporaryPTMods).toEqual([
      expect.objectContaining({ power: 3, toughness: 3, expiresAt: 'end_of_turn' }),
    ]);
  });

  it('creates a tapped and attacking copy for Sandstorm Crasher and schedules next-end-step sacrifice', async () => {
    const gameId = createGameId();
    trackedGameIds.add(gameId);
    const attackerId = 'p1' as PlayerID;
    const defenderId = 'p2' as PlayerID;
    const game = seedCombatGame(gameId, attackerId, defenderId);

    (game.state as any).battlefield = [
      createAttacker(
        'sandstorm_crasher',
        attackerId,
        'Sandstorm Crasher',
        "Trample\nYou may exert this creature as it attacks. When you do, create a tapped and attacking token that's a copy of target creature you control. Sacrifice the token at the beginning of the next end step. (An exerted creature won't untap during your next untap step.)",
        3,
        4,
      ),
      createAttacker('copy_source', attackerId, 'Copy Source', '', 5, 5),
    ];

    const emitted: Array<{ room?: string; event: string; payload: any }> = [];
    const { socket: attackerSocket, handlers: attackerHandlers } = createMockSocket(attackerId, emitted, gameId);
    const { socket: defenderSocket } = createMockSocket(defenderId, emitted, gameId);
    const io = createMockIo(emitted, [attackerSocket, defenderSocket]);
    registerResolutionHandlers(io as any, attackerSocket as any);
    registerResolutionHandlers(io as any, defenderSocket as any);
    registerCombatHandlers(io as any, attackerSocket as any);

    await attackerHandlers.declareAttackers({
      gameId,
      attackers: [{ creatureId: 'sandstorm_crasher', targetPlayerId: defenderId }],
    });

    const exertStep = findExertStep(gameId, attackerId) as any;
    expect(exertStep).toBeDefined();

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(exertStep.id),
      selections: 'exert',
    });

    expect((((game.state as any).stack || []) as any[])).toHaveLength(1);

    game.applyEvent({ type: 'resolveTopOfStack' } as any);

    const targetStep = findTargetSelectionStep(gameId, attackerId, (entry: any) => entry?.targetedTriggeredAbility === true) as any;
    expect(targetStep).toBeDefined();
    expect((targetStep.validTargets || []).map((entry: any) => entry.id)).toContain('copy_source');

    await attackerHandlers.submitResolutionResponse({
      gameId,
      stepId: String(targetStep.id),
      selections: ['copy_source'],
    });

    const battlefield = ((game.state as any).battlefield || []) as any[];
    const tokens = battlefield.filter((permanent: any) => permanent?.isToken === true);
    const delayedSacrifice = ((game.state as any).pendingSacrificeAtNextEndStep || []) as any[];
    const delayedExile = ((game.state as any).pendingExileAtEndOfCombat || []) as any[];

    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({
      attacking: defenderId,
      tapped: true,
      copiedFromPermanentId: 'copy_source',
    });
    expect(tokens[0]?.card?.name).toBe('Copy Source');
    expect(delayedSacrifice).toHaveLength(1);
    expect(delayedSacrifice[0]?.permanentId).toBe(tokens[0]?.id);
    expect(delayedExile).toHaveLength(0);
  });
});