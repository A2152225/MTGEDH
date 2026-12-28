import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGameIfNotExists, deleteGame, getEvents, initDb } from '../src/db/index.js';
import { ensureLocalCardLookupIndexSync, lookupLocalCardByNameSync } from '../src/services/localCardLookup.js';
import { registerGameActions } from '../src/socket/game-actions.js';
import { initializePriorityResolutionHandler, registerResolutionHandlers } from '../src/socket/resolution.js';
import { games } from '../src/socket/socket.js';
import { ensureGame, transformDbEventsForReplay } from '../src/socket/util.js';
import '../src/state/modules/priority.js';
import { createInitialGameState } from '../src/state/gameState.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';
import { tryResolveTriggerViaOracleIR } from '../src/state/modules/oracleIrTriggerExecution.js';
import { executeTriggerEffect } from '../src/state/modules/stackExecuteTriggerEffectUtils.js';
import { checkAsEntersCopyChoiceForNewPermanents } from '../src/state/modules/asEntersCopyChoice.js';
import { parseCopyEntryExceptions } from '../src/state/modules/copyEntryExceptions.js';
import { parseSacrificeWhat } from '../../rules-engine/src/oracleIRExecutorBattlefieldSacrificeWhat.js';
import { buildSpellTargetListFromRequirements } from '../src/socket/game-actions-handlers/gameActionsSpellTargetSelection.js';
import { dealCombatDamage } from '../src/state/modules/turn.js';
import { getTurnScopedSpellTriggerSources } from '../src/state/modules/triggers/turnScopedSpellTriggers.js';
import { retargetStackItem } from '../src/state/modules/oracleIrStackAnnouncement.js';

function liveCard(name: string, id: string) {
  const card = lookupLocalCardByNameSync(name) as any;
  if (!card) throw new Error('Missing local card ' + name);
  const oracle = String(card.oracle_text || '').trim()
    || (card.card_faces || []).map((face: any) => String(face?.oracle_text || '').trim()).filter(Boolean).join('\n');
  return { ...card, id, oracle_text: oracle };
}

function createIo(emitted: any[], sockets: any[] = []) {
  return {
    to: (room: string) => ({ emit: (event: string, payload: any) => emitted.push({ room, event, payload }) }),
    emit: (event: string, payload: any) => emitted.push({ event, payload }),
    sockets: { sockets: new Map(sockets.map((socket, index) => [`s_${index}`, socket])) },
  } as any;
}

function createSocket(playerId: string, gameId: string, emitted: any[]) {
  const handlers: Record<string, Function> = {};
  const socket = {
    data: { spectator: false, playerId, gameId },
    rooms: new Set<string>([gameId]),
    on: (event: string, handler: Function) => { handlers[event] = handler; },
    emit: (event: string, payload: any) => { emitted.push({ event, payload }); },
  };
  return { socket, handlers };
}

describe('2026-12-25 issue reports', () => {
  let gameSeq = 0;
  let gameId = 'test_today_issues';

  beforeAll(async () => {
    await initDb();
    ensureLocalCardLookupIndexSync();
    initializePriorityResolutionHandler(createIo([]));
  });

  beforeEach(async () => {
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    process.env.ORACLE_IR_TRIGGER_PRIMARY = '1';
    gameSeq += 1;
    gameId = `test_today_issues_${gameSeq}`;
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* fresh id */ }
  });

  afterEach(async () => {
    ResolutionQueueManager.removeQueue(gameId);
    games.delete(gameId as any);
    try { await deleteGame(gameId); } catch { /* already gone */ }
  });

  function setup() {
    createGameIfNotExists(gameId, 'commander', 40, undefined, 'p1');
    const game = ensureGame(gameId) as any;
    games.set(gameId as any, game);
    Object.assign(game.state, {
      players: [
        { id: 'p1', name: 'P1', spectator: false, life: 40 },
        { id: 'p2', name: 'P2', spectator: false, life: 40 },
      ],
      life: { p1: 40, p2: 40 },
      turnPlayer: 'p1',
      activePlayer: 'p1',
      priority: 'p1',
      phase: 'precombatMain',
      step: 'MAIN1',
      stack: [],
      battlefield: [],
      zones: {
        p1: { hand: [], library: [], graveyard: [], exile: [], handCount: 0, libraryCount: 0, graveyardCount: 0, exileCount: 0 },
        p2: { hand: [], library: [], graveyard: [], exile: [], handCount: 0, libraryCount: 0, graveyardCount: 0, exileCount: 0 },
      },
    });
    game.libraries = new Map([['p1', []], ['p2', []]]);
    const emitted: any[] = [];
    const { socket, handlers } = createSocket('p1', gameId, emitted);
    const io = createIo(emitted, [socket]);
    registerGameActions(io as any, socket as any);
    registerResolutionHandlers(io as any, socket as any);
    return { game, handlers };
  }

  it('#131 queues one Kynaios land choice per player', () => {
    const { game } = setup();
    (game.state as any).zones.p1.hand = [{ id: 'plains_1', name: 'Plains', type_line: 'Basic Land — Plains' }];
    tryResolveTriggerViaOracleIR(game, {
      controller: 'p1' as any,
      sourceName: 'Kynaios and Tiro of Meletis',
      effectText: "draw a card. Each player may put a land card from their hand onto the battlefield, then each opponent who didn't draws a card.",
      triggerItem: { id: 'kynaios_trigger_1', source: 'kynaios_1', permanentId: 'kynaios_1', gameId },
    });
    const steps = ResolutionQueueManager.getQueue(gameId).steps || [];
    expect(steps.filter((step) => step.type === ResolutionStepType.KYNAIOS_CHOICE).length).toBeGreaterThanOrEqual(2);
    expect(steps.filter((step) => step.type === ResolutionStepType.GRAVEYARD_SELECTION)).toHaveLength(0);
  });

  it('#132 retargeting a copied spell rebuilds stack targetDetails', () => {
    const { game } = setup();
    (game.state as any).battlefield = [
      { id: 'bear_a', controller: 'p1', owner: 'p1', card: { name: 'Bear A', type_line: 'Creature — Bear' } },
      { id: 'bear_b', controller: 'p2', owner: 'p2', card: { name: 'Bear B', type_line: 'Creature — Bear' } },
    ];
    const copy = {
      id: 'copy_spell',
      type: 'spell',
      controller: 'p1',
      targets: ['bear_a'],
      targetDetails: [{ id: 'bear_a', type: 'permanent', name: 'Bear A' }],
      card: { name: 'Shock', type_line: 'Instant' },
    };
    retargetStackItem(game.state, copy, ['bear_b']);
    expect(copy.targets).toEqual(['bear_b']);
    expect(copy.targetDetails?.[0]?.id).toBe('bear_b');
    expect(copy.targetDetails?.[0]?.name).toBe('Bear B');
  });

  it('#133 sends squad mana totals so Hullbreachers can pay with 7 mana', async () => {
    const { game, handlers } = setup();
    const hull = liveCard('Imperial Hullbreachers', 'hull_1');
    (game.state as any).zones.p1.hand = [hull];
    (game.state as any).zones.p1.handCount = 1;
    (game.state as any).manaPool = {
      p1: { white: 2, blue: 0, black: 0, red: 0, green: 0, colorless: 5 },
    };
    await handlers.requestCastSpell({ gameId, cardId: 'hull_1' });
    const squadStep = ResolutionQueueManager.getQueue(gameId).steps.find((step: any) => step.type === 'squad_cost_payment') as any;
    expect(squadStep).toBeTruthy();
    expect(String(squadStep.spellManaCost || '')).toMatch(/\{2\}\{W\}/);
    expect(squadStep.availableMana).toBeTruthy();
  });

  it('#134 parses Klingon or Warrior and queues a sacrifice after yes', async () => {
    expect(parseSacrificeWhat({ kind: 'raw', text: 'a Klingon or Warrior' })).toMatchObject({
      type: 'creature',
      subtypesAny: ['klingon', 'warrior'],
    });
    const { game, handlers } = setup();
    const kahless = liveCard('The Promise of Kahless', 'kahless_card');
    (game.state as any).battlefield = [
      { id: 'klingon_1', controller: 'p1', owner: 'p1', card: { name: 'Klingon Citizen', type_line: 'Creature — Klingon Citizen', power: '1', toughness: '1' } },
    ];
    (game.state as any).zones.p1.graveyard = [{ id: 'gy_w', name: 'Fallen Warrior', type_line: 'Creature — Klingon Warrior' }];
    (game.state as any).stack = [{
      id: 'kahless_spell', type: 'spell', controller: 'p1',
      card: kahless,
    }];
    game.resolveTopOfStack();
    const yesStep = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
    expect(yesStep).toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: yesStep.id, selections: ['yes'], cancelled: false });
    const sacStep = ResolutionQueueManager.getQueue(gameId).steps.find((step: any) => step.type === ResolutionStepType.TARGET_SELECTION) as any;
    expect(sacStep).toBeTruthy();
    expect((sacStep.validTargets || []).map((target: any) => target.id)).toContain('klingon_1');
    await handlers.submitResolutionResponse({ gameId, stepId: sacStep.id, selections: ['klingon_1'], cancelled: false });
    expect(((game.state as any).battlefield || []).map((perm: any) => perm.card?.id || perm.id)).toEqual(
      expect.arrayContaining(['gy_w']),
    );
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.card?.name === 'Fallen Warrior')).toBe(true);
    expect(((game.state as any).zones.p1.graveyard || []).map((card: any) => card.id)).toContain('klingon_1');

    const events = transformDbEventsForReplay(getEvents(gameId) as any);
    const replay = createInitialGameState(`${gameId}_replay`);
    replay.applyEvent({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    replay.applyEvent({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    (replay.state as any).battlefield = [
      { id: 'klingon_1', controller: 'p1', owner: 'p1', card: { name: 'Klingon Citizen', type_line: 'Creature — Klingon Citizen', power: '1', toughness: '1' } },
    ];
    (replay.state as any).zones = {
      p1: { hand: [], library: [], graveyard: [{ id: 'gy_w', name: 'Fallen Warrior', type_line: 'Creature — Klingon Warrior' }], exile: [] },
      p2: { hand: [], library: [], graveyard: [], exile: [] },
    };
    (replay.state as any).stack = [{ id: 'kahless_spell', type: 'spell', controller: 'p1', card: kahless }];
    replay.replay(events as any);
    expect(((replay.state as any).battlefield || []).filter((perm: any) => perm.card?.name === 'Fallen Warrior' || perm.card?.id === 'gy_w')).toHaveLength(1);
  });

  it('#135 Kor sacrifice draws and pumps Klingons', async () => {
    const { game, handlers } = setup();
    const kor = liveCard('Kor, Cause of Vengeance', 'kor_card');
    (game.state as any).battlefield = [
      { id: 'kor_1', controller: 'p1', owner: 'p1', card: { ...kor, name: kor.name }, basePower: 4, baseToughness: 4 },
      { id: 'tribble_1', controller: 'p1', owner: 'p1', card: { name: 'Tribble', type_line: 'Creature — Tribble', power: '1', toughness: '1' } },
    ];
    const lib = [{ id: 'lib1', name: 'Plains', type_line: 'Basic Land — Plains' }];
    (game.state as any).zones.p1.library = [...lib];
    game.libraries = new Map([['p1', [...lib]], ['p2', []]]);
    (game.state as any).stack = [{
      id: 'kor_trig', type: 'triggered_ability', controller: 'p1', source: 'kor_1', permanentId: 'kor_1',
      sourceName: kor.name,
      description: 'you may sacrifice another creature. If you do, draw a card, then Klingons and Warriors you control get +2/+2 until end of turn.',
      effect: 'you may sacrifice another creature. If you do, draw a card, then Klingons and Warriors you control get +2/+2 until end of turn.',
      card: kor,
      optionalTriggeredAbilityDecisionApplied: true,
    }];
    game.resolveTopOfStack();
    const first = ResolutionQueueManager.getQueue(gameId).steps[0] as any;
    expect(first).toBeTruthy();
    if (first.type === ResolutionStepType.OPTION_CHOICE || first.type === 'option_choice') {
      await handlers.submitResolutionResponse({ gameId, stepId: first.id, selections: ['yes'], cancelled: false });
    }
    const sac = ResolutionQueueManager.getQueue(gameId).steps.find((step: any) => step.type === ResolutionStepType.TARGET_SELECTION) as any;
    expect(sac).toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: sac.id, selections: ['tribble_1'], cancelled: false });
    expect(((game.state as any).battlefield || []).map((perm: any) => perm.id)).not.toContain('tribble_1');
    expect(((game.state as any).zones.p1.hand || []).map((card: any) => card.name)).toContain('Plains');
    const korPerm = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'kor_1');
    expect(Number(korPerm?.effectivePower ?? korPerm?.power ?? korPerm?.card?.power)).toBeGreaterThanOrEqual(6);

    const events = transformDbEventsForReplay(getEvents(gameId) as any);
    const replay = createInitialGameState(`${gameId}_replay`);
    replay.applyEvent({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    replay.applyEvent({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    (replay.state as any).battlefield = [
      { id: 'kor_1', controller: 'p1', owner: 'p1', card: { ...kor, name: kor.name }, basePower: 4, baseToughness: 4 },
      { id: 'tribble_1', controller: 'p1', owner: 'p1', card: { name: 'Tribble', type_line: 'Creature — Tribble', power: '1', toughness: '1' } },
    ];
    (replay.state as any).zones = {
      p1: { hand: [], library: [...lib], graveyard: [], exile: [] },
      p2: { hand: [], library: [], graveyard: [], exile: [] },
    };
    replay.libraries = new Map([['p1', [...lib]], ['p2', []]]);
    (replay.state as any).stack = [{
      id: 'kor_trig', type: 'triggered_ability', controller: 'p1', source: 'kor_1', permanentId: 'kor_1',
      sourceName: kor.name,
      description: 'you may sacrifice another creature. If you do, draw a card, then Klingons and Warriors you control get +2/+2 until end of turn.',
      effect: 'you may sacrifice another creature. If you do, draw a card, then Klingons and Warriors you control get +2/+2 until end of turn.',
      card: kor,
      optionalTriggeredAbilityDecisionApplied: true,
    }];
    replay.replay(events as any);
    expect(((replay.state as any).battlefield || []).map((perm: any) => perm.id)).not.toContain('tribble_1');
    expect(((replay.state as any).zones.p1.hand || []).filter((card: any) => card.name === 'Plains')).toHaveLength(1);
    const replayKor = ((replay.state as any).battlefield || []).find((perm: any) => perm.id === 'kor_1');
    expect(Number(replayKor?.effectivePower ?? replayKor?.power ?? replayKor?.card?.power)).toBeGreaterThanOrEqual(6);
  });

  it('#136 Own the Day untaps attackers, schedules extra combat, and persists it', () => {
    const { game } = setup();
    const own = liveCard('Own the Day', 'own_card');
    (game.state as any).phase = 'postcombatMain';
    (game.state as any).step = 'MAIN2';
    (game.state as any).battlefield = [
      { id: 'atk_1', controller: 'p1', owner: 'p1', tapped: true, attackedThisTurn: true, card: { name: 'Kor', type_line: 'Creature — Klingon', power: '4', toughness: '4' } },
      { id: 'idle_1', controller: 'p1', owner: 'p1', tapped: true, card: { name: 'Idle', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ];
    (game.state as any).stack = [{ id: 'own_spell', type: 'spell', controller: 'p1', card: own }];
    game.resolveTopOfStack();
    const attacker = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'atk_1');
    const idle = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'idle_1');
    expect(attacker?.tapped).toBe(false);
    expect(idle?.tapped).toBe(true);
    expect(((game.state as any).extraCombats || []).length).toBeGreaterThanOrEqual(1);
    game.nextStep();
    expect(String((game.state as any).step || '')).toMatch(/BEGIN_COMBAT|beginCombat/i);

    const events = getEvents(gameId);
    expect(events.some((event: any) => event.type === 'scheduleExtraCombat')).toBe(true);
    const replay = createInitialGameState(`${gameId}_replay`);
    replay.applyEvent({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    replay.applyEvent({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    (replay.state as any).battlefield = [
      { id: 'atk_1', controller: 'p1', owner: 'p1', tapped: true, attackedThisTurn: true, card: { name: 'Kor', type_line: 'Creature — Klingon', power: '4', toughness: '4' } },
    ];
    replay.replay(transformDbEventsForReplay(events as any) as any);
    expect(((replay.state as any).extraCombats || []).length).toBeGreaterThanOrEqual(1);
  });

  it('#137 Right of Vengeance destroys the damaging creature and makes a token', () => {
    const { game } = setup();
    const rov = liveCard('Right of Vengeance', 'rov_card');
    (game.state as any).activePlayer = 'p2';
    (game.state as any).turnPlayer = 'p2';
    (game.state as any).phase = 'combat';
    (game.state as any).step = 'COMBAT_DAMAGE';
    (game.state as any).battlefield = [
      { id: 'enemy_1', controller: 'p2', owner: 'p2', attacking: 'p1', tapped: true, summoningSickness: false, card: { name: 'Attacker', type_line: 'Creature — Soldier', power: '2', toughness: '2', oracle_text: '' } },
    ];
    (game.state as any).stack = [{ id: 'rov_spell', type: 'spell', controller: 'p1', card: rov }];
    game.resolveTopOfStack();
    expect(getTurnScopedSpellTriggerSources(game.state).length).toBeGreaterThan(0);
    dealCombatDamage(game as any);
    game.resolveTopOfStack();
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'enemy_1')).toBe(false);
    expect(((game.state as any).battlefield || []).some((perm: any) => /Klingon Warrior/i.test(String(perm.card?.name || perm.card?.type_line || '')))).toBe(true);
  });

  it('#137 stationed Spacecraft that deals combat damage is destroyed and makes a token', () => {
    const { game } = setup();
    const rov = liveCard('Right of Vengeance', 'rov_card');
    const defiant = liveCard('U.S.S. Defiant, Tough Little Ship', 'def_card');
    (game.state as any).activePlayer = 'p2';
    (game.state as any).turnPlayer = 'p2';
    (game.state as any).phase = 'combat';
    (game.state as any).step = 'COMBAT_DAMAGE';
    (game.state as any).battlefield = [
      {
        id: 'def_1', controller: 'p2', owner: 'p2', attacking: 'p1', tapped: true, summoningSickness: false,
        counters: { charge: 5 },
        card: defiant,
      },
    ];
    (game.state as any).stack = [{ id: 'rov_spell', type: 'spell', controller: 'p1', card: rov }];
    game.resolveTopOfStack();
    expect(getTurnScopedSpellTriggerSources(game.state).length).toBeGreaterThan(0);
    dealCombatDamage(game as any);
    game.resolveTopOfStack();
    expect(((game.state as any).battlefield || []).some((perm: any) => perm.id === 'def_1')).toBe(false);
    expect(((game.state as any).battlefield || []).filter((perm: any) => /Klingon Warrior/i.test(String(perm.card?.name || perm.card?.type_line || '')))).toHaveLength(1);

    const events = transformDbEventsForReplay(getEvents(gameId) as any);
    const replay = createInitialGameState(`${gameId}_replay`);
    replay.applyEvent({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    replay.applyEvent({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    (replay.state as any).battlefield = [{
      id: 'def_1', controller: 'p2', owner: 'p2', attacking: 'p1', tapped: true, summoningSickness: false,
      counters: { charge: 5 },
      card: { ...defiant },
    }];
    (replay.state as any).stack = [{ id: 'rov_spell', type: 'spell', controller: 'p1', card: rov }];
    replay.replay(events as any);
    expect(((replay.state as any).battlefield || []).some((perm: any) => perm.id === 'def_1')).toBe(false);
    expect(((replay.state as any).battlefield || []).filter((perm: any) => /Klingon Warrior/i.test(String(perm.card?.name || perm.card?.type_line || '')))).toHaveLength(1);
  });

  it('#138 Valorous Stance target list includes controller', () => {
    const { game } = setup();
    (game.state as any).battlefield = [
      { id: 'bear_a', controller: 'p1', owner: 'p1', card: { name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
      { id: 'bear_b', controller: 'p2', owner: 'p2', card: { name: 'Bear', type_line: 'Creature — Bear', power: '2', toughness: '2' } },
    ];
    const targets = buildSpellTargetListFromRequirements(game, 'p1', { targetTypes: ['creature'] });
    expect(targets.find((target) => target.id === 'bear_a')?.controller).toBe('p1');
    expect(targets.find((target) => target.id === 'bear_b')?.controller).toBe('p2');
  });

  it('#139 Voq queues a graveyard copy and applies Klingon Spy exceptions', async () => {
    const { game, handlers } = setup();
    const voq = liveCard('Voq, Torchbearer', 'voq_card');
    expect(parseCopyEntryExceptions(voq.oracle_text)).toMatchObject({
      addSubtypes: expect.arrayContaining(['Klingon', 'Spy']),
      abilities: expect.arrayContaining(['Menace']),
    });
    (game.state as any).battlefield = [{
      id: 'voq_1', controller: 'p1', owner: 'p1',
      card: voq,
    }];
    (game.state as any).zones.p1.graveyard = [{
      id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2', oracle_text: '',
    }];
    checkAsEntersCopyChoiceForNewPermanents(game, gameId);
    const step = ResolutionQueueManager.getQueue(gameId).steps.find((entry: any) => entry.asEntersCopyChoice === true) as any;
    expect(step).toBeTruthy();
    expect((step.validTargets || []).map((target: any) => target.id)).toContain('gy_bear');
    await handlers.submitResolutionResponse({ gameId, stepId: step.id, selections: ['gy_bear'], cancelled: false });
    const copied = ((game.state as any).battlefield || []).find((perm: any) => perm.id === 'voq_1');
    expect(copied?.card?.name).toBe('Grizzly Bears');
    expect(String(copied?.card?.type_line || '')).toMatch(/Klingon/i);
    expect(((game.state as any).zones.p1.graveyard || []).map((card: any) => card.id)).toContain('gy_bear');

    const events = getEvents(gameId).filter((event: any) => event.type === 'permanentBecomeCopyResolve');
    expect(events).toHaveLength(1);
    const replay = createInitialGameState(`${gameId}_replay`);
    replay.applyEvent({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    replay.applyEvent({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    (replay.state as any).battlefield = [{ id: 'voq_1', controller: 'p1', owner: 'p1', card: { ...voq } }];
    (replay.state as any).zones = {
      p1: { graveyard: [{ id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }] },
      p2: { graveyard: [] },
    };
    const stored = events[0] as any;
    replay.applyEvent({ type: stored.type, ...(stored.payload && typeof stored.payload === 'object' ? stored.payload : stored) } as any);
    const replayed = ((replay.state as any).battlefield || []).find((perm: any) => perm.id === 'voq_1');
    expect(replayed?.card?.name).toBe('Grizzly Bears');
    expect(String(replayed?.card?.type_line || '')).toMatch(/Klingon/i);
  });

  it('#140 stationed Defiant is a legal creature target', () => {
    const { game } = setup();
    const defiant = liveCard('U.S.S. Defiant, Tough Little Ship', 'def_card');
    (game.state as any).battlefield = [{
      id: 'def_1', controller: 'p1', owner: 'p1', counters: { charge: 5 }, card: defiant,
    }];
    const targets = buildSpellTargetListFromRequirements(game, 'p1', { targetTypes: ['creature'] });
    expect(targets.map((target) => target.id)).toContain('def_1');
  });

  it('#141 Herald\'s Horn looks even when the top card is not the chosen type', () => {
    const { game } = setup();
    const horn = liveCard("Herald's Horn", 'horn_card');
    (game.state as any).battlefield = [{
      id: 'horn_1', controller: 'p1', owner: 'p1', chosenCreatureType: 'Bear',
      card: { ...horn, chosenCreatureType: 'Bear' },
    }];
    const lib = [
      { id: 'top_k', name: 'Klingon Warrior', type_line: 'Creature — Klingon Warrior' },
      { id: 'lib2', name: 'Plains', type_line: 'Basic Land — Plains' },
    ];
    (game.state as any).zones.p1.library = [...lib];
    game.libraries = new Map([['p1', [...lib]], ['p2', []]]);
    executeTriggerEffect(game, 'p1' as any, horn.name, "look at the top card of your library. If it's a creature card of the chosen type, you may reveal it and put it into your hand.", {
      source: 'horn_1', permanentId: 'horn_1', sourceName: horn.name, gameId,
    });
    const look = ResolutionQueueManager.getQueue(gameId).steps.find((step: any) => step.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(look).toBeTruthy();
    expect((look.availableCards || []).map((card: any) => card.id || card.name)).toEqual(expect.arrayContaining(['top_k']));
    expect(look.remainderDestination).toBe('top');
  });

  it('#142 taking the Horn card still leaves the draw-step card', async () => {
    const { game, handlers } = setup();
    const horn = liveCard("Herald's Horn", 'horn_card');
    (game.state as any).phase = 'beginning';
    (game.state as any).step = 'UPKEEP';
    (game.state as any).battlefield = [{
      id: 'horn_1', controller: 'p1', owner: 'p1', chosenCreatureType: 'Klingon',
      card: { ...horn, chosenCreatureType: 'Klingon' },
    }];
    const lib = [
      { id: 'top_k', name: 'Klingon Warrior', type_line: 'Creature — Klingon Warrior' },
      { id: 'draw_me', name: 'Plains', type_line: 'Basic Land — Plains' },
    ];
    (game.state as any).zones.p1.library = [...lib];
    game.libraries = new Map([['p1', [...lib]], ['p2', []]]);
    executeTriggerEffect(game, 'p1' as any, horn.name, "look at the top card of your library. If it's a creature card of the chosen type, you may reveal it and put it into your hand.", {
      source: 'horn_1', permanentId: 'horn_1', sourceName: horn.name, gameId,
    });
    const look = ResolutionQueueManager.getQueue(gameId).steps.find((step: any) => step.type === ResolutionStepType.LIBRARY_SEARCH) as any;
    expect(look).toBeTruthy();
    await handlers.submitResolutionResponse({ gameId, stepId: look.id, selections: ['top_k'], cancelled: false });
    expect(((game.state as any).zones.p1.hand || []).map((card: any) => card.id)).toContain('top_k');
    expect(ResolutionQueueManager.getQueue(gameId).steps.filter((step: any) => step.type === ResolutionStepType.LIBRARY_SEARCH)).toHaveLength(0);
    game.nextStep();
    expect(((game.state as any).zones.p1.hand || []).map((card: any) => card.id)).toEqual(expect.arrayContaining(['top_k', 'draw_me']));

    const events = transformDbEventsForReplay(getEvents(gameId) as any);
    const replay = createInitialGameState(`${gameId}_replay`);
    replay.applyEvent({ type: 'join', playerId: 'p1', name: 'P1' } as any);
    replay.applyEvent({ type: 'join', playerId: 'p2', name: 'P2' } as any);
    (replay.state as any).battlefield = [{
      id: 'horn_1', controller: 'p1', owner: 'p1', chosenCreatureType: 'Klingon',
      card: { ...horn, chosenCreatureType: 'Klingon' },
    }];
    (replay.state as any).zones = {
      p1: { hand: [], library: [...lib], graveyard: [], exile: [] },
      p2: { hand: [], library: [], graveyard: [], exile: [] },
    };
    replay.libraries = new Map([['p1', [...lib]], ['p2', []]]);
    replay.replay(events as any);
    expect(((replay.state as any).zones.p1.hand || []).filter((card: any) => card.id === 'top_k')).toHaveLength(1);
  });

  it('#143 Kang offers every creature you control, with controller', () => {
    const { game } = setup();
    const kang = liveCard('Kang, Suspicious Captain', 'kang_card');
    (game.state as any).battlefield = [
      { id: 'kang_1', controller: 'p1', owner: 'p1', card: kang },
      { id: 'ally_1', controller: 'p1', owner: 'p1', card: { name: 'Klingon Warrior', type_line: 'Creature — Klingon Warrior', power: '2', toughness: '2' } },
      { id: 'ally_2', controller: 'p1', owner: 'p1', card: { name: 'Kor, Cause of Vengeance', type_line: 'Legendary Creature — Klingon Warrior Officer', power: '4', toughness: '4' } },
    ];
    (game.state as any).stack = [{
      id: 'kang_trig', type: 'triggered_ability', controller: 'p1', source: 'kang_1', permanentId: 'kang_1',
      sourceName: kang.name,
      description: 'put a +1/+1 counter on target creature you control.',
      effect: 'put a +1/+1 counter on target creature you control.',
      card: kang,
    }];
    game.resolveTopOfStack();
    const step = ResolutionQueueManager.getQueue(gameId).steps.find((entry: any) => entry.type === ResolutionStepType.TARGET_SELECTION) as any;
    expect(step).toBeTruthy();
    const ids = (step.validTargets || []).map((target: any) => target.id);
    expect(ids).toEqual(expect.arrayContaining(['kang_1', 'ally_1', 'ally_2']));
    expect((step.validTargets || []).every((target: any) => target.controller === 'p1')).toBe(true);
  });
});
