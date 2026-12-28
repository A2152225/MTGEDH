import { afterEach, describe, expect, it } from 'vitest';
import { tryDeferTriggeredAbilityTargetSelection } from '../src/state/modules/stackResolveTriggeredAbilityTargetPromptUtils.js';
import { inferTriggeredAbilityTargetMetadata } from '../src/state/modules/inferTriggeredAbilityTargetMetadata.js';
import { handleTargetedTriggeredAbilityTargetSelection } from '../src/socket/resolution-handlers/targetSelectionTriggeredAbilityTargetHandlers.js';
import { tryResolveSpellViaOracleIR } from '../src/state/modules/oracleIrSpellExecution.js';
import { ResolutionQueueManager, ResolutionStepType } from '../src/state/resolution/index.js';

function makeIo() {
  const emitted: any[] = [];
  const io: any = { to: () => ({ emit: (...args: any[]) => emitted.push(args) }) };
  return { io, emitted };
}

function makePlayerZones(library: any[] = []) {
  return {
    hand: [],
    handCount: 0,
    graveyard: [],
    graveyardCount: 0,
    exile: [],
    exileCount: 0,
    library: library.map((c) => ({ ...c })),
    libraryCount: library.length,
  };
}

function makeBaseGame(gameId: string, stack: any[] = [], battlefield: any[] = []) {
  const p1Lib = [
    { id: 'p1_lib_1', name: 'Island', type_line: 'Basic Land — Island' },
    { id: 'p1_lib_2', name: 'Plains', type_line: 'Basic Land — Plains' },
  ];
  const p2Lib = [
    { id: 'p2_lib_1', name: 'Mountain', type_line: 'Basic Land — Mountain' },
    { id: 'p2_lib_2', name: 'Forest', type_line: 'Basic Land — Forest' },
  ];
  const state: any = {
    turnPlayer: 'p1',
    activePlayer: 'p1',
    players: [
      { id: 'p1', name: 'P1', life: 40, library: p1Lib.map((c) => ({ ...c })), hand: [], graveyard: [], exile: [] },
      { id: 'p2', name: 'P2', life: 40, library: p2Lib.map((c) => ({ ...c })), hand: [], graveyard: [], exile: [] },
    ],
    zones: {
      p1: makePlayerZones(p1Lib),
      p2: makePlayerZones(p2Lib),
    },
    battlefield: battlefield.map((p) => ({ ...p })),
    stack: stack.map((s) => ({ ...s })),
  };
  const libraries = new Map<string, any[]>([
    ['p1', p1Lib.map((c) => ({ ...c }))],
    ['p2', p2Lib.map((c) => ({ ...c }))],
  ]);
  const { io } = makeIo();
  const game: any = {
    gameId,
    state,
    libraries,
    io,
    seq: { value: 1 },
    bumpSeq: () => { game.seq.value += 1; },
  };
  game.ctx = game;
  return { game, state, io };
}

const createdGames: string[] = [];
afterEach(() => {
  while (createdGames.length > 0) {
    const id = createdGames.pop()!;
    ResolutionQueueManager.removeQueue(id);
  }
});

describe('full_1227 server bridges wave 1: ETB & multi-target stack targeting', () => {
  it('Fear of Impostors ETB queues stack TARGET_SELECTION and counters the chosen spell', async () => {
    const gameId = 'am67_w1_fear_of_impostors';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const effect = 'When this creature enters, counter target spell. Its controller manifests dread.';
    const meta = inferTriggeredAbilityTargetMetadata(effect);
    expect(meta.targetType).toBe('spell');

    const oppSpell = {
      id: 'stack_shock_p2',
      type: 'spell',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'card_shock', name: 'Shock', type_line: 'Instant', oracle_text: 'Shock deals 2 damage to any target.' },
    };
    const triggerItem = {
      id: 'trig_fear',
      type: 'triggered_ability',
      triggerType: 'etb',
      source: 'perm_fear',
      sourceName: 'Fear of Impostors',
      controller: 'p1',
      description: effect,
      effect,
      requiresTarget: meta.requiresTarget,
      targetType: meta.targetType,
      targets: [],
    };
    const { game, state, io } = makeBaseGame(gameId, [oppSpell, triggerItem], [
      { id: 'perm_fear', controller: 'p1', owner: 'p1', card: { id: 'c_fear', name: 'Fear of Impostors', type_line: 'Enchantment Creature — Nightmare' } },
    ]);

    const deferred = tryDeferTriggeredAbilityTargetSelection(game, triggerItem, state, {
      triggerController: 'p1' as any,
      sourceName: 'Fear of Impostors',
      sourceId: 'perm_fear',
      description: effect,
      triggerType: 'etb',
    });
    expect(deferred).toBe(true);

    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.validTargets?.map((t: any) => t.id)).toEqual(['stack_shock_p2']);

    ResolutionQueueManager.completeStep(gameId, step.id, { stepId: step.id, playerId: 'p1' as any, selections: ['stack_shock_p2'] });
    handleTargetedTriggeredAbilityTargetSelection(io, game, gameId, step, {
      stepId: step.id,
      playerId: 'p1' as any,
      selections: ['stack_shock_p2'],
      cancelled: false,
    });

    expect(state.stack.some((s: any) => s.id === 'stack_shock_p2')).toBe(false);
    expect(state.zones.p2.graveyard.some((c: any) => c.name === 'Shock')).toBe(true);
  });

  it('Aven Interrupter ETB queues stack TARGET_SELECTION (even if uncounterable) and exiles the chosen spell', async () => {
    const gameId = 'am67_w1_aven_interrupter';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const effect = 'When this creature enters, exile target spell. It becomes plotted.';
    const meta = inferTriggeredAbilityTargetMetadata(effect);
    expect(meta.targetType).toBe('spell');

    const oppSpell = {
      id: 'stack_abrupt_p2',
      type: 'spell',
      controller: 'p2',
      owner: 'p2',
      canBeCountered: false,
      card: { id: 'card_abrupt', name: 'Abrupt Decay', type_line: 'Instant', oracle_text: "This spell can't be countered." },
    };
    const triggerItem = {
      id: 'trig_aven',
      type: 'triggered_ability',
      triggerType: 'etb',
      source: 'perm_aven',
      sourceName: 'Aven Interrupter',
      controller: 'p1',
      description: effect,
      effect,
      requiresTarget: meta.requiresTarget,
      targetType: meta.targetType,
      targets: [],
    };
    const { game, state, io } = makeBaseGame(gameId, [oppSpell, triggerItem], [
      { id: 'perm_aven', controller: 'p1', owner: 'p1', card: { id: 'c_aven', name: 'Aven Interrupter', type_line: 'Creature — Bird Rogue' } },
    ]);

    const deferred = tryDeferTriggeredAbilityTargetSelection(game, triggerItem, state, {
      triggerController: 'p1' as any,
      sourceName: 'Aven Interrupter',
      sourceId: 'perm_aven',
      description: effect,
      triggerType: 'etb',
    });
    expect(deferred).toBe(true);

    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.validTargets?.map((t: any) => t.id)).toEqual(['stack_abrupt_p2']);

    ResolutionQueueManager.completeStep(gameId, step.id, { stepId: step.id, playerId: 'p1' as any, selections: ['stack_abrupt_p2'] });
    handleTargetedTriggeredAbilityTargetSelection(io, game, gameId, step, {
      stepId: step.id,
      playerId: 'p1' as any,
      selections: ['stack_abrupt_p2'],
      cancelled: false,
    });

    expect(state.stack.some((s: any) => s.id === 'stack_abrupt_p2')).toBe(false);
    expect(state.zones.p2.exile.some((c: any) => c.name === 'Abrupt Decay')).toBe(true);
  });

  it("Tishana's Tidebinder ETB queues ability-only stack TARGET_SELECTION (minTargets 0) and counters the chosen ability", async () => {
    const gameId = 'am67_w1_tishanas_tidebinder';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const effect = 'When this creature enters, counter up to one target activated or triggered ability. If an ability of an artifact, creature, or planeswalker is countered this way, that permanent loses all abilities for as long as this creature remains on the battlefield.';
    const meta = inferTriggeredAbilityTargetMetadata(effect);
    expect(meta.targetType).toBe('ability');

    const oppSpell = {
      id: 'stack_shock_p2',
      type: 'spell',
      controller: 'p2',
      card: { id: 'card_shock', name: 'Shock', type_line: 'Instant' },
    };
    const oppAbility = {
      id: 'stack_act_p2',
      type: 'activated_ability',
      controller: 'p2',
      source: 'perm_prodigal',
      sourceName: 'Prodigal Sorcerer',
      description: 'Deal 1 damage to any target.',
    };
    const triggerItem = {
      id: 'trig_tidebinder',
      type: 'triggered_ability',
      triggerType: 'etb',
      source: 'perm_tide',
      sourceName: "Tishana's Tidebinder",
      controller: 'p1',
      description: effect,
      effect,
      requiresTarget: meta.requiresTarget,
      targetType: meta.targetType,
      minTargets: meta.minTargets,
      maxTargets: meta.maxTargets,
      targets: [],
    };
    const { game, state, io } = makeBaseGame(gameId, [oppSpell, oppAbility, triggerItem], [
      { id: 'perm_tide', controller: 'p1', owner: 'p1', card: { id: 'c_tide', name: "Tishana's Tidebinder", type_line: 'Creature — Merfolk Wizard' } },
      { id: 'perm_prodigal', controller: 'p2', owner: 'p2', card: { id: 'c_prod', name: 'Prodigal Sorcerer', type_line: 'Creature — Human Wizard' } },
    ]);

    const deferred = tryDeferTriggeredAbilityTargetSelection(game, triggerItem, state, {
      triggerController: 'p1' as any,
      sourceName: "Tishana's Tidebinder",
      sourceId: 'perm_tide',
      description: effect,
      triggerType: 'etb',
    });
    expect(deferred).toBe(true);

    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.minTargets).toBe(0);
    expect(step?.maxTargets).toBe(1);
    expect(step?.validTargets?.map((t: any) => t.id)).toEqual(['stack_act_p2']);

    ResolutionQueueManager.completeStep(gameId, step.id, { stepId: step.id, playerId: 'p1' as any, selections: ['stack_act_p2'] });
    handleTargetedTriggeredAbilityTargetSelection(io, game, gameId, step, {
      stepId: step.id,
      playerId: 'p1' as any,
      selections: ['stack_act_p2'],
      cancelled: false,
    });

    expect(state.stack.some((s: any) => s.id === 'stack_act_p2')).toBe(false);
  });

  it('Sister of Silence ETB matches instant/sorcery spells and activated/triggered abilities, excluding creature spells', () => {
    const gameId = 'am67_w1_sister_of_silence';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const effect = 'Psychic Abomination — When this creature enters, counter target instant spell, sorcery spell, activated ability, or triggered ability.';
    const meta = inferTriggeredAbilityTargetMetadata(effect);
    expect(meta.targetType).toBe('spell_or_ability');

    const creatureSpell = {
      id: 'stack_bear_p2',
      type: 'spell',
      controller: 'p2',
      card: { id: 'card_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear' },
    };
    const instantSpell = {
      id: 'stack_opt_p2',
      type: 'spell',
      controller: 'p2',
      card: { id: 'card_opt', name: 'Opt', type_line: 'Instant' },
    };
    const oppAbility = {
      id: 'stack_trig_p2',
      type: 'triggered_ability',
      controller: 'p2',
      sourceName: 'Soul Warden',
      description: 'You gain 1 life.',
    };
    const triggerItem = {
      id: 'trig_sister',
      type: 'triggered_ability',
      triggerType: 'etb',
      source: 'perm_sister',
      sourceName: 'Sister of Silence',
      controller: 'p1',
      description: effect,
      effect,
      requiresTarget: meta.requiresTarget,
      targetType: meta.targetType,
      targets: [],
    };
    const { game, state } = makeBaseGame(gameId, [creatureSpell, instantSpell, oppAbility, triggerItem]);

    const deferred = tryDeferTriggeredAbilityTargetSelection(game, triggerItem, state, {
      triggerController: 'p1' as any,
      sourceName: 'Sister of Silence',
      sourceId: 'perm_sister',
      description: effect,
      triggerType: 'etb',
    });
    expect(deferred).toBe(true);

    const step = ResolutionQueueManager.getNextStep(gameId) as any;
    expect(step?.type).toBe(ResolutionStepType.TARGET_SELECTION);
    expect(step?.validTargets?.map((t: any) => t.id)).toEqual(['stack_opt_p2', 'stack_trig_p2']);
  });

  it('Repulsive Mutation multi-target spell binds both battlefield creature and stack spell targetSpellId', () => {
    const gameId = 'am67_w1_repulsive_mutation';
    createdGames.push(gameId);
    ResolutionQueueManager.removeQueue(gameId);

    const oppSpell = {
      id: 'stack_bolt_p2',
      type: 'spell',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'card_bolt', name: 'Lightning Bolt', type_line: 'Instant' },
    };
    const bear = {
      id: 'perm_bear_p1',
      controller: 'p1',
      owner: 'p1',
      counters: {},
      card: { id: 'c_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
    };
    const { game, state } = makeBaseGame(gameId, [oppSpell], [bear]);

    const oracleText = 'Put X +1/+1 counters on target creature you control. Then counter up to one target spell unless its controller pays mana equal to the greatest power among creatures you control.';
    const prevSpellPrimary = process.env.ORACLE_IR_SPELL_PRIMARY;
    process.env.ORACLE_IR_SPELL_PRIMARY = '1';
    let res: any;
    try {
      res = tryResolveSpellViaOracleIR(game, {
        controller: 'p1' as any,
        spellName: 'Repulsive Mutation',
        oracleText,
        sourceId: 'stack_rm',
        targets: ['perm_bear_p1', 'stack_bolt_p2'],
        xValue: 2,
      });
    } finally {
      if (prevSpellPrimary === undefined) delete process.env.ORACLE_IR_SPELL_PRIMARY;
      else process.env.ORACLE_IR_SPELL_PRIMARY = prevSpellPrimary;
    }

    expect(res.handled).toBe(true);
    expect((state.battlefield[0].counters || {})['+1/+1']).toBe(2);
    // Either queued an unless-pay choice prompt or countered the spell directly, with no automation_gap_recorded
    const queuedStep = ResolutionQueueManager.getNextStep(gameId);
    const countered = !state.stack.some((s: any) => s.id === 'stack_bolt_p2');
    expect(Boolean(queuedStep) || countered).toBe(true);
  });
});
