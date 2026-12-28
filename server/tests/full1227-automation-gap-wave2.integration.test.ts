import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';

function makeState(overrides: Record<string, any> = {}): any {
  const players = overrides.players ?? [
    { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [] },
    { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
  ];
  const zones = overrides.zones ?? {
    p1: {
      hand: [...(players[0]?.hand || [])],
      graveyard: [...(players[0]?.graveyard || [])],
      library: [...(players[0]?.library || [])],
      exile: [...(players[0]?.exile || [])],
    },
    p2: {
      hand: [...(players[1]?.hand || [])],
      graveyard: [...(players[1]?.graveyard || [])],
      library: [...(players[1]?.library || [])],
      exile: [...(players[1]?.exile || [])],
    },
  };
  return {
    id: 'test_full1227_ag_wave2',
    turnNumber: 3,
    turnPlayer: 'p1',
    phase: 'precombatMain',
    step: 'MAIN1',
    players,
    zones,
    battlefield: [],
    stack: [],
    lifeGainedThisTurn: {},
    lifeLostThisTurn: {},
    ...overrides,
  };
}

function perm(id: string, controller: string, name: string, typeLine: string, extra: Record<string, any> = {}): any {
  const { card: extraCard, ...rest } = extra;
  return {
    id,
    controller,
    owner: controller,
    counters: {},
    ...rest,
    card: { id: id + '_c', name, type_line: typeLine, oracle_text: '', ...(extraCard || {}) },
  };
}

describe('full_1227 automation_gap Wave 2 (attach + move_zone)', () => {
  it('Inventory Management: attaches Auras and Equipment you control to a creature you control (and no-ops cleanly with none)', () => {
    const ir = parseOracleTextToIR(
      'For each Aura and Equipment you control, you may attach it to a creature you control.',
      'Inventory Management',
    );
    const steps = ir.abilities[0].steps;

    const emptyState = makeState({
      battlefield: [perm('c1', 'p1', 'Grizzly Bears', 'Creature — Bear')],
    });
    const rEmpty = applyOracleIRStepsToGameState(emptyState, steps, { controllerId: 'p1', sourceName: 'Inventory Management' } as any, { allowOptional: true });
    expect(rEmpty.automationGaps).toHaveLength(0);

    const state = makeState({
      battlefield: [
        perm('c1', 'p1', 'Grizzly Bears', 'Creature — Bear'),
        perm('eq1', 'p1', 'Bonesplitter', 'Artifact — Equipment'),
        perm('au1', 'p1', 'Rancor', 'Enchantment — Aura'),
      ],
    });
    const r = applyOracleIRStepsToGameState(state, steps, { controllerId: 'p1', sourceName: 'Inventory Management' } as any, { allowOptional: true });
    expect(r.automationGaps).toHaveLength(0);
    const eq = (r.state.battlefield as any[]).find((p) => p.id === 'eq1');
    const au = (r.state.battlefield as any[]).find((p) => p.id === 'au1');
    expect(eq.attachedTo).toBe('c1');
    expect(au.attachedTo).toBe('c1');
  });

  it('Armed and Armored + Frodo, Determined Hero: generic Equipment attach clauses', () => {
    const irArmed = parseOracleTextToIR('Attach any number of Equipment you control to it.', 'Armed and Armored');
    const stateArmed = makeState({
      battlefield: [
        perm('dw1', 'p1', 'Dwarven Soldier', 'Creature — Dwarf Soldier'),
        perm('eq1', 'p1', 'Swiftfoot Boots', 'Artifact — Equipment'),
      ],
    });
    const rArmed = applyOracleIRStepsToGameState(
      stateArmed,
      irArmed.abilities[0].steps,
      { controllerId: 'p1', sourceName: 'Armed and Armored', targetCreatureId: 'dw1' } as any,
    );
    expect(rArmed.automationGaps).toHaveLength(0);
    expect(((rArmed.state.battlefield as any[]).find((p) => p.id === 'eq1')).attachedTo).toBe('dw1');

    const irFrodo = parseOracleTextToIR(
      'Whenever Frodo enters or attacks, you may attach target Equipment you control with mana value 2 or 3 to Frodo.',
      'Frodo, Determined Hero',
    );
    const stateFrodo = makeState({
      battlefield: [
        perm('frodo', 'p1', 'Frodo, Determined Hero', 'Legendary Creature — Halfling Soldier'),
        perm('eq2', 'p1', 'Lightning Greaves', 'Artifact — Equipment', { card: { cmc: 2, mana_cost: '{2}' } }),
      ],
    });
    const rFrodo = applyOracleIRStepsToGameState(
      stateFrodo,
      irFrodo.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'frodo', sourceName: 'Frodo, Determined Hero', selectorContext: { chosenObjectIds: ['eq2'] } } as any,
      { allowOptional: true },
    );
    expect(rFrodo.automationGaps).toHaveLength(0);
    expect(((rFrodo.state.battlefield as any[]).find((p) => p.id === 'eq2')).attachedTo).toBe('frodo');
  });

  it("Dragon's Approach / Sphinx's Approach: exile this spell and four named cards from your graveyard", () => {
    const ir = parseOracleTextToIR(
      "You may exile Dragon's Approach and four cards named Dragon's Approach from your graveyard.",
      "Dragon's Approach",
    );
    const steps = ir.abilities[0].steps;

    // Fewer than 4 in graveyard -> legal no-op, no automation gap
    const rFew = applyOracleIRStepsToGameState(
      makeState(),
      steps,
      { controllerId: 'p1', sourceName: "Dragon's Approach" } as any,
      { allowOptional: true },
    );
    expect(rFew.automationGaps).toHaveLength(0);

    // 4 in graveyard -> exiles all 4
    const gy = [1, 2, 3, 4].map((n) => ({ id: 'da_' + n, name: "Dragon's Approach", type_line: 'Sorcery' }));
    const state4 = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: gy, library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const r4 = applyOracleIRStepsToGameState(
      state4,
      steps,
      { controllerId: 'p1', sourceName: "Dragon's Approach" } as any,
      { allowOptional: true },
    );
    expect(r4.automationGaps).toHaveLength(0);
    const p1 = r4.state.players.find((p: any) => p.id === 'p1') as any;
    expect(p1.exile.length).toBe(4);
    expect(p1.graveyard.length).toBe(0);
  });

  it("Kozilek's Command + Bloodthirsty Adversary + Wildfire Devils: graveyard exile move_zone selectors", () => {
    // Kozilek's Command: Exile up to X target cards from graveyards
    const kozStep: any = {
      kind: 'move_zone',
      to: 'exile',
      what: { kind: 'raw', text: 'up to X target cards from graveyards' },
      raw: 'Exile up to X target cards from graveyards',
    };
    const stateKoz = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [{ id: 'g1', name: 'Opt', type_line: 'Instant' }], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [{ id: 'g2', name: 'Bolt', type_line: 'Instant' }], library: [], exile: [] },
      ],
    });
    const rKoz = applyOracleIRStepsToGameState(
      stateKoz,
      [kozStep],
      { controllerId: 'p1', sourceName: "Kozilek's Command", xValue: 2, selectorContext: { chosenObjectIds: ['g1', 'g2'] } } as any,
    );
    expect(rKoz.automationGaps).toHaveLength(0);
    expect((rKoz.state.players[0] as any).exile.length).toBe(1);
    expect((rKoz.state.players[1] as any).exile.length).toBe(1);

    // Bloodthirsty Adversary: trailing "and copy them"
    const baStep: any = {
      kind: 'move_zone',
      to: 'exile',
      what: { kind: 'raw', text: 'up to 2 target instant and/or sorcery cards with mana value 3 or less from your graveyard and copy them' },
      raw: 'then exile up to 2 target instant and/or sorcery cards with mana value 3 or less from your graveyard and copy them',
    };
    const stateBa = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [{ id: 'b1', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1 }], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const rBa = applyOracleIRStepsToGameState(
      stateBa,
      [baStep],
      { controllerId: 'p1', sourceName: 'Bloodthirsty Adversary', selectorContext: { chosenObjectIds: ['b1'] } } as any,
    );
    expect(rBa.automationGaps).toHaveLength(0);
    expect((rBa.state.players[0] as any).exile.length).toBe(1);

    // Wildfire Devils: "an instant or sorcery card from target player's graveyard"
    const wdIr = parseOracleTextToIR(
      'That player exiles an instant or sorcery card from their graveyard.',
      'Wildfire Devils',
    );
    const stateWd = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [{ id: 'w1', name: 'Ponder', type_line: 'Sorcery' }], library: [], exile: [] },
      ],
    });
    const rWd = applyOracleIRStepsToGameState(
      stateWd,
      wdIr.abilities[0].steps,
      { controllerId: 'p1', sourceName: 'Wildfire Devils', targetPlayerId: 'p2' } as any,
    );
    expect(rWd.automationGaps).toHaveLength(0);
    expect((rWd.state.players[1] as any).exile.length).toBe(1);
  });

  it('Auratouched Mage / Solemn Doomguide / Gathering Stone: referenced-card move_zone fallback when no prior card exists or card is bound', () => {
    const auraStep: any = {
      kind: 'move_zone',
      to: 'battlefield',
      what: { kind: 'raw', text: 'that Aura card' },
      raw: 'put that Aura card onto the battlefield attached to it',
    };
    const rAuraEmpty = applyOracleIRStepsToGameState(
      makeState({ battlefield: [perm('am1', 'p1', 'Auratouched Mage', 'Creature — Human Wizard')] }),
      [auraStep],
      { controllerId: 'p1', sourceId: 'am1', sourceName: 'Auratouched Mage' } as any,
    );
    expect(rAuraEmpty.automationGaps).toHaveLength(0);

    const returnStep: any = {
      kind: 'move_zone',
      to: 'battlefield',
      what: { kind: 'raw', text: 'the card' },
      raw: 'return the card to the battlefield',
    };
    const rRetEmpty = applyOracleIRStepsToGameState(
      makeState(),
      [returnStep],
      { controllerId: 'p1', sourceName: 'Solemn Doomguide' } as any,
    );
    expect(rRetEmpty.automationGaps).toHaveLength(0);
  });
});
