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
    id: 'test_full1227_nsc_wave2',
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
    tapped: false,
    counters: {},
    ...rest,
    card: { id: id + '_c', name, type_line: typeLine, oracle_text: '', ...(extraCard || {}) },
  };
}

describe('full_1227 no_state_change Wave 2 (Heroes\' Bane power counters, Curfew each-player bounce, Leitmotif named grant, Shellshock mass damage, Fell Beast\'s Shriek goad)', () => {
  it("Heroes' Bane: Put X +1/+1 counters on this creature, where X is its power uses current power including +1/+1 counters", () => {
    const hydra = perm('hb_1', 'p1', "Heroes' Bane", 'Creature — Hydra', {
      power: 0,
      toughness: 0,
      counters: { '+1/+1': 4 },
      card: { power: '0', toughness: '0' },
    });
    const state = makeState({ battlefield: [hydra] });
    const ir = parseOracleTextToIR(
      '{2}{G}{G}: Put X +1/+1 counters on this creature, where X is its power.',
      "Heroes' Bane",
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'hb_1', sourceName: "Heroes' Bane" } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    const updated = (res.state.battlefield as any[]).find((p) => p.id === 'hb_1');
    expect(updated.counters['+1/+1']).toBe(8);
  });

  it("Curfew: Each player returns a creature they control to its owner's hand bounces one creature per player", () => {
    const state = makeState({
      battlefield: [
        perm('b1', 'p1', 'Grizzly Bears', 'Creature — Bear'),
        perm('b2', 'p2', 'Hill Giant', 'Creature — Giant'),
      ],
    });
    const ir = parseOracleTextToIR("Each player returns a creature they control to its owner's hand.", 'Curfew');
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceName: 'Curfew' } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect((res.state.battlefield as any[]).length).toBe(0);
    expect(((res.state.players as any[]).find((p) => p.id === 'p1').hand || []).some((c: any) => c.name === 'Grizzly Bears')).toBe(true);
    expect(((res.state.players as any[]).find((p) => p.id === 'p2').hand || []).some((c: any) => c.name === 'Hill Giant')).toBe(true);
  });

  it("Leitmotif Composer: grant_temporary_ability resolves 'creatures named <name>'", () => {
    const state = makeState({
      battlefield: [
        perm('lc_1', 'p1', 'Leitmotif Composer', 'Creature — Human Bard'),
        perm('lc_2', 'p1', 'Leitmotif Composer', 'Creature — Human Bard'),
        perm('b2', 'p1', 'Grizzly Bears', 'Creature — Bear'),
      ],
    });
    const ir = parseOracleTextToIR(
      "{2}{U}: Creatures named Leitmotif Composer can't be blocked this turn.",
      'Leitmotif Composer',
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'lc_1', sourceName: 'Leitmotif Composer' } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect(res.log.some((l) => /2 permanent/i.test(l) || /Leitmotif Composer/i.test(l))).toBe(true);
    const lc1 = (res.state.battlefield as any[]).find((p) => p.id === 'lc_1');
    const lc2 = (res.state.battlefield as any[]).find((p) => p.id === 'lc_2');
    const b2 = (res.state.battlefield as any[]).find((p) => p.id === 'b2');
    expect(Array.isArray(lc1.temporaryEffects) && lc1.temporaryEffects.length > 0).toBe(true);
    expect(Array.isArray(lc2.temporaryEffects) && lc2.temporaryEffects.length > 0).toBe(true);
    expect(Array.isArray(b2.temporaryEffects) ? b2.temporaryEffects.length : 0).toBe(0);
  });

  it('Shellshock: deals X damage to each of those creatures using bound targets/chosenObjectIds', () => {
    const state = makeState({
      battlefield: [
        perm('b2', 'p2', 'Hill Giant', 'Creature — Giant', { power: 3, toughness: 3, card: { power: '3', toughness: '3' } }),
      ],
    });
    const ir = parseOracleTextToIR(
      'For each opponent, choose up to one target creature that player controls. Shellshock deals X damage to each of those creatures. You create a Mutagen token for each creature dealt damage this way.',
      'Shellshock',
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Shellshock',
        xValue: 2,
        targetCreatureId: 'b2',
        selectorContext: { targetCreatureId: 'b2', chosenObjectIds: ['b2'] },
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    const giant = (res.state.battlefield as any[]).find((p) => p.id === 'b2');
    expect(Number(giant?.damageMarked ?? giant?.damage ?? 0)).toBe(2);
  });

  it("Fell Beast's Shriek: goad 'the chosen creatures' succeeds cleanly when 0 opponent creatures exist or from antecedent IDs", () => {
    // Case A: Opponent controls 0 creatures -> goad "the chosen creatures" is a legal 0-creature no-op (no automation gap)
    const emptyOppState = makeState({
      battlefield: [perm('b1', 'p1', 'Grizzly Bears', 'Creature — Bear')],
    });
    const ir = parseOracleTextToIR(
      'Each opponent chooses a creature they control. Tap and goad the chosen creatures.',
      "Fell Beast's Shriek",
    );
    const resEmpty = applyOracleIRStepsToGameState(
      emptyOppState,
      ir.abilities.flatMap((a: any) => a.steps),
      { controllerId: 'p1', sourceName: "Fell Beast's Shriek" } as any,
    );
    expect(resEmpty.automationGaps).toHaveLength(0);

    // Case B: Antecedent IDs populated (e.g. after resume) -> goads the chosen creature
    const stateWithOpp = makeState({
      battlefield: [perm('b2', 'p2', 'Hill Giant', 'Creature — Giant')],
    });
    const resGoad = applyOracleIRStepsToGameState(
      stateWithOpp,
      ir.abilities.flatMap((a: any) => a.steps).slice(2), // goad step directly
      {
        controllerId: 'p1',
        sourceName: "Fell Beast's Shriek",
        lastAntecedentBattlefieldPermanentIds: ['b2'],
        selectorContext: { chosenObjectIds: ['b2'] },
      } as any,
    );
    expect(resGoad.automationGaps).toHaveLength(0);
    const giant = (resGoad.state.battlefield as any[]).find((p) => p.id === 'b2');
    expect(giant.goadedBy).toContain('p1');
  });
});
