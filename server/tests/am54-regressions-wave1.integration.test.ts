import { describe, expect, it } from 'vitest';
import { filterGraveyardTargetsByEffectPhrase } from '../src/state/modules/triggerGraveyardTargetTextFilter.js';
import { ORACLE_IR_FALLBACK_STEP_KINDS } from '../src/state/modules/trigger-runtime-wiring.js';
import { ORACLE_IR_ACTIVATED_STEP_KINDS } from '../src/state/modules/oracleIrStepWiring.js';
import { clearChooseThenSacrificeRestAnsweredGaps } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.js';
import { queueEachPlayerChooseThenSacrificeRestPrompts } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerChooseSacrificeRestPrompts.js';
import { handleChooseThenSacrificeRestTargetSelection } from '../src/socket/resolution-handlers/chooseThenSacrificeRestTargetSelection.js';
import { ResolutionQueueManager } from '../src/state/resolution/index.js';
import { buildSacrificedCostLastKnownSnapshot, activationSourceLastKnownContext } from '../src/state/modules/sacrificedCostLastKnown.js';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { collectCardColors } from '../../rules-engine/src/oracleIRExecutorZoneOpsCardTypeMatchers.js';
import { cardMatchesMoveZoneSingleTargetCriteria } from '../../rules-engine/src/oracleIRExecutorZoneOpsSingleTargetMatchers.js';

describe('AM-54 Wave 1 regressions', () => {
  it('Ragnarok: filterGraveyardTargetsByEffectPhrase does not greedily cross an earlier target clause', () => {
    const gy = [
      { id: 'g1', name: 'Grizzly Bears', type_line: 'Creature — Bear', colors: ['G'] },
      { id: 'g2', name: 'Lightning Bolt', type_line: 'Instant', colors: ['R'] },
      { id: 'g3', name: 'Forest', type_line: 'Basic Land — Forest', colors: [] },
      { id: 'g4', name: 'Memnite', type_line: 'Artifact Creature — Construct', colors: [] },
      { id: 'g5', name: 'Ragnarok, Divine Deliverance', type_line: 'Legendary Creature — Beast Avatar', colors: ['B', 'G'] },
    ];
    const state = { turnNumber: 3, zones: { p1: { graveyard: gy } } };
    const text = 'destroy target permanent and return target nonlegendary permanent card from your graveyard to the battlefield';
    const hits = filterGraveyardTargetsByEffectPhrase(state, text, gy).map((c) => c.name);
    expect(hits).toEqual(['Grizzly Bears', 'Forest', 'Memnite']);
  });

  it('Crypt Angel: collectCardColors does not treat {B} black mana cost as blue (U)', () => {
    const blackCreature = { id: 'b1', name: 'Dark Confidant', type_line: 'Creature — Human Wizard', colors: ['B'], mana_cost: '{1}{B}' };
    expect(collectCardColors(blackCreature)).toEqual(['B']);
    expect(cardMatchesMoveZoneSingleTargetCriteria(blackCreature, { cardType: 'creature', colorsAnyOf: ['U', 'R'] })).toBe(false);
    const redCreature = { id: 'r1', name: 'Hill Giant', type_line: 'Creature — Giant', colors: ['R'], mana_cost: '{3}{R}' };
    expect(cardMatchesMoveZoneSingleTargetCriteria(redCreature, { cardType: 'creature', colorsAnyOf: ['U', 'R'] })).toBe(true);
  });

  it('Wiring: move_counters, put_on_bottom, and remove_from_combat are in ORACLE_IR_FALLBACK_STEP_KINDS and ACTIVATED', () => {
    for (const kind of ['move_counters', 'put_on_bottom', 'remove_from_combat']) {
      expect(ORACLE_IR_FALLBACK_STEP_KINDS.has(kind)).toBe(true);
      expect(ORACLE_IR_ACTIVATED_STEP_KINDS.has(kind)).toBe(true);
    }
  });

  it('Liliana -9: answering each_player_choose_then_sacrifice_rest clears player_choice gap even when permanent id != stack item id', async () => {
    const gameId = 'am54_liliana_gap_test';
    ResolutionQueueManager.removeQueue(gameId);
    const ir = parseOracleTextToIR('-9: Each opponent chooses a permanent they control of each permanent type and sacrifices the rest.', 'Liliana, Dreadhorde General');
    const step = ir.abilities[0].steps[0] as any;
    const state: any = {
      turnPlayer: 'p1',
      players: [{ id: 'p1', name: 'P1', life: 40 }, { id: 'p2', name: 'P2', life: 40 }],
      zones: { p1: { hand: [], graveyard: [], library: [], exile: [] }, p2: { hand: [], graveyard: [], library: [], exile: [] } },
      battlefield: [
        { id: 'p2_land1', controller: 'p2', owner: 'p2', card: { id: 'c_l1', name: 'Island', type_line: 'Basic Land — Island' } },
        { id: 'p2_land2', controller: 'p2', owner: 'p2', card: { id: 'c_l2', name: 'Swamp', type_line: 'Basic Land — Swamp' } },
        { id: 'p2_cr1', controller: 'p2', owner: 'p2', card: { id: 'c_cr1', name: 'Hill Giant', type_line: 'Creature — Giant' } },
      ],
      oracleAutomationGaps: [{
        id: 'gap_liliana_1',
        classification: 'player_choice',
        stepKind: 'each_player_choose_then_sacrifice_rest',
        sourceId: 'perm_liliana',
        sourceName: 'Liliana, Dreadhorde General',
        raw: step.raw,
      }],
    };
    const ctx: any = { state, gameId, libraries: new Map(), bumpSeq: () => {} };
    queueEachPlayerChooseThenSacrificeRestPrompts(ctx, {
      controller: 'p1' as any,
      card: { id: 'card_liliana', name: 'Liliana, Dreadhorde General' },
      effectiveCard: { id: 'card_liliana', name: 'Liliana, Dreadhorde General' },
      item: { id: 'ability_stack_99', source: 'perm_liliana' },
      gameId,
      step,
      result: { appliedSteps: [], skippedSteps: [], remainingSteps: [], automationGaps: [] } as any,
      irCtx: { controllerId: 'p1', sourceId: 'perm_liliana', sourceName: 'Liliana, Dreadhorde General' } as any,
    });
    const queue = ResolutionQueueManager.getQueue(gameId);
    expect(queue.steps.length).toBe(1);
    const promptStep = queue.steps[0];
    const emitted: any[] = [];
    const io: any = { to: () => ({ emit: (...args: any[]) => emitted.push(args) }) };
    const game: any = { state, libraries: new Map(), seq: { value: 1 }, bumpSeq: () => {} };
    await handleChooseThenSacrificeRestTargetSelection(io, game, gameId, promptStep, {
      stepId: promptStep.id,
      playerId: 'p2' as any,
      selections: ['p2_land1', 'p2_cr1'],
      cancelled: false,
    });
    expect(state.oracleAutomationGaps || []).toEqual([]);
    expect(state.battlefield.map((p: any) => p.id)).toEqual(['p2_land1', 'p2_cr1']);
    ResolutionQueueManager.removeQueue(gameId);
  });

  it('Zack Fair: moves last-known counters and re-attaches Equipment that was attached to Zack Fair (and succeeds with 0 Equipment)', () => {
    const ir = parseOracleTextToIR("{1}, Sacrifice Zack Fair: Target creature you control gains indestructible until end of turn. Put Zack Fair's counters on that creature and attach an Equipment that was attached to Zack Fair to that creature.", 'Zack Fair');
    const zackPerm: any = {
      id: 'perm_zack',
      controller: 'p1',
      counters: { '+1/+1': 2 },
      attachments: ['perm_eq'],
      card: { id: 'c_zack', name: 'Zack Fair', type_line: 'Legendary Creature — Human Soldier', power: '0', toughness: '1' },
    };
    const eqPerm: any = { id: 'perm_eq', controller: 'p1', attachedTo: 'perm_zack', card: { id: 'c_eq', name: 'Buster Sword', type_line: 'Artifact — Equipment' } };
    const memPerm: any = { id: 'perm_mem', controller: 'p1', counters: {}, card: { id: 'c_mem', name: 'Memnite', type_line: 'Artifact Creature — Construct' } };
    const snap = buildSacrificedCostLastKnownSnapshot({ battlefield: [zackPerm, eqPerm, memPerm] }, zackPerm.id);
    const lki = activationSourceLastKnownContext({ source: 'perm_zack', sourceLastKnown: snap }, 'perm_zack', [eqPerm, memPerm]);
    const state: any = {
      players: [{ id: 'p1', life: 40, hand: [], graveyard: [], library: [], exile: [] }, { id: 'p2', life: 40, hand: [], graveyard: [], library: [], exile: [] }],
      battlefield: [memPerm, { ...eqPerm, attachedTo: undefined }],
      stack: [],
    };
    const res = applyOracleIRStepsToGameState(state, ir.abilities[0].steps, {
      controllerId: 'p1',
      sourceId: 'perm_zack',
      sourceName: 'Zack Fair',
      targetCreatureId: 'perm_mem',
      ...lki,
    });
    expect(res.skippedSteps).toEqual([]);
    expect(res.automationGaps).toEqual([]);
    expect((res.state.battlefield[0] as any).counters).toEqual({ '+1/+1': 2 });
    expect((res.state.battlefield[1] as any).attachedTo).toBe('perm_mem');

    // With 0 Equipment attached, still succeeds cleanly with 0 gaps
    const stateNoEq: any = {
      players: [{ id: 'p1', life: 40, hand: [], graveyard: [], library: [], exile: [] }, { id: 'p2', life: 40, hand: [], graveyard: [], library: [], exile: [] }],
      battlefield: [{ id: 'perm_mem', controller: 'p1', counters: {}, card: { id: 'c_mem', name: 'Memnite', type_line: 'Artifact Creature — Construct' } }],
      stack: [],
    };
    const resNoEq = applyOracleIRStepsToGameState(stateNoEq, ir.abilities[0].steps, {
      controllerId: 'p1',
      sourceId: 'perm_zack',
      sourceName: 'Zack Fair',
      targetCreatureId: 'perm_mem',
      sourceLastKnownPermanent: { id: 'perm_zack', counters: { '+1/+1': 1 }, card: { name: 'Zack Fair' } },
    });
    expect(resNoEq.skippedSteps).toEqual([]);
    expect(resNoEq.automationGaps).toEqual([]);
    expect((resNoEq.state.battlefield[0] as any).counters).toEqual({ '+1/+1': 1 });
  });

  it('The Unluckiest Planeswalker -3: moves Auras attached to controller to opponent (and succeeds with 0 Auras attached)', () => {
    const ir = parseOracleTextToIR('-3: Discard your hand, then draw cards equal to twice the number of Auras you control. For each Aura attached to you, attach it to an opponent of your choice.', 'The Unluckiest Planeswalker');
    const stateWithAura: any = {
      players: [
        { id: 'p1', life: 40, hand: [{ id: 'h1', name: 'Forest', type_line: 'Basic Land' }], graveyard: [], library: [{ id: 'l1', name: 'Mountain', type_line: 'Basic Land' }, { id: 'l2', name: 'Plains', type_line: 'Basic Land' }], exile: [] },
        { id: 'p2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
      battlefield: [{ id: 'aura1', controller: 'p2', attachedTo: 'p1', card: { name: 'Curse of Opulence', type_line: 'Enchantment — Aura Curse', oracle_text: 'Enchant player' } }],
      stack: [],
    };
    const res1 = applyOracleIRStepsToGameState(stateWithAura, ir.abilities[0].steps, { controllerId: 'p1', sourceName: 'The Unluckiest Planeswalker' });
    expect(res1.skippedSteps).toEqual([]);
    expect(res1.automationGaps).toEqual([]);
    expect((res1.state.battlefield[0] as any).attachedTo).toBe('p2');

    // 0 Auras attached to controller -> still succeeds with 0 gaps
    const stateNoAura: any = {
      players: [
        { id: 'p1', life: 40, hand: [{ id: 'h1', name: 'Forest', type_line: 'Basic Land' }], graveyard: [], library: [{ id: 'l1', name: 'Mountain', type_line: 'Basic Land' }], exile: [] },
        { id: 'p2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
      battlefield: [{ id: 'aura2', controller: 'p1', attachedTo: 'perm_cr', card: { name: 'Sweep Aura', type_line: 'Enchantment — Aura', oracle_text: 'Enchant creature' } }],
      stack: [],
    };
    const res0 = applyOracleIRStepsToGameState(stateNoAura, ir.abilities[0].steps, { controllerId: 'p1', sourceName: 'The Unluckiest Planeswalker' });
    expect(res0.skippedSteps).toEqual([]);
    expect(res0.automationGaps).toEqual([]);
  });
});
