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
    id: 'test_full1227_nsc_wave1',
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

describe('full_1227 no_state_change Wave 1 (quantity/life/mana-spent, change_target, stack-to-library)', () => {
  it('Spoils of the Vault: loses 1 life for each of the exiled cards', () => {
    const lib = [
      { id: 'l1', name: 'Swamp', type_line: 'Basic Land — Swamp' },
      { id: 'l2', name: 'Dark Ritual', type_line: 'Instant' },
      { id: 'l3', name: 'Sol Ring', type_line: 'Artifact' },
      { id: 'l4', name: 'Island', type_line: 'Basic Land — Island' },
    ];
    const state = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [...lib], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const ir = parseOracleTextToIR(
      'Choose a card name. Reveal cards from the top of your library until you reveal a card with that name, then put that card into your hand. Exile all other cards revealed this way, and you lose 1 life for each of the exiled cards.',
      'Spoils of the Vault',
    );
    // Simulate resume after library_search revealed l1, l2, l3 and put Sol Ring (l3) into hand
    const afterSearch = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps.slice(3),
      {
        controllerId: 'p1',
        sourceName: 'Spoils of the Vault',
        chosenCardName: 'Sol Ring',
        lastExiledCards: [lib[0], lib[1]],
        lastExiledCardCount: 2,
        selectorContext: { chosenCardName: 'Sol Ring' },
      } as any,
    );
    expect(afterSearch.automationGaps).toHaveLength(0);
    const p1 = (afterSearch.state.players as any[]).find((p) => p.id === 'p1');
    expect(p1.life).toBe(38); // 2 exiled cards (Swamp, Dark Ritual) -> lose 2 life
  });

  it('Devouring Greed: base 2 life plus 2 life for each Spirit sacrificed this way, then gain that much life', () => {
    const state = makeState();
    const ir = parseOracleTextToIR(
      'As an additional cost to cast this spell, you may sacrifice any number of Spirits.\nTarget player loses 2 life plus 2 life for each Spirit sacrificed this way. You gain that much life.',
      'Devouring Greed',
    );
    // Case A: 0 Spirits sacrificed -> target loses 2, controller gains 2
    const res0 = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Devouring Greed',
        targetPlayerId: 'p2',
        selectorContext: { targetPlayerId: 'p2' },
      } as any,
    );
    expect(res0.automationGaps).toHaveLength(0);
    expect((res0.state.players as any[]).find((p) => p.id === 'p2').life).toBe(38);
    expect((res0.state.players as any[]).find((p) => p.id === 'p1').life).toBe(42);

    // Case B: 2 Spirits sacrificed -> target loses 6, controller gains 6
    const res2 = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Devouring Greed',
        targetPlayerId: 'p2',
        lastSacrificedPermanents: [
          perm('sp1', 'p1', 'Kami', 'Creature — Spirit'),
          perm('sp2', 'p1', 'Kami 2', 'Creature — Spirit'),
        ],
        selectorContext: { targetPlayerId: 'p2' },
      } as any,
    );
    expect(res2.automationGaps).toHaveLength(0);
    expect((res2.state.players as any[]).find((p) => p.id === 'p2').life).toBe(34);
    expect((res2.state.players as any[]).find((p) => p.id === 'p1').life).toBe(46);
  });

  it('Jeleva, Nephalia\'s Scourge: exiles top X cards where X is the amount of mana spent to cast this permanent', () => {
    const p1Lib = Array.from({ length: 6 }, (_, i) => ({ id: 'p1l' + i, name: 'Card ' + i, type_line: 'Instant' }));
    const p2Lib = Array.from({ length: 6 }, (_, i) => ({ id: 'p2l' + i, name: 'Card ' + i, type_line: 'Instant' }));
    const jeleva = perm('jel_1', 'p1', "Jeleva, Nephalia's Scourge", 'Legendary Creature — Vampire Wizard', {
      manaSpentTotal: 4,
      card: { mana_cost: '{1}{U}{B}{R}', cmc: 4 },
    });
    const state = makeState({
      battlefield: [jeleva],
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [...p1Lib], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [...p2Lib], exile: [] },
      ],
    });
    const ir = parseOracleTextToIR(
      "When Jeleva, Nephalia's Scourge enters, each player exiles the top X cards of their library, where X is the amount of mana spent to cast Jeleva.",
      "Jeleva, Nephalia's Scourge",
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceId: 'jel_1',
        sourceName: "Jeleva, Nephalia's Scourge",
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect(((res.state.players as any[]).find((p) => p.id === 'p1').exile || []).length).toBe(4);
    expect(((res.state.players as any[]).find((p) => p.id === 'p2').exile || []).length).toBe(4);
  });

  it('Deflection / Sideswipe: change_target parses "change any targets of" and requests choose_new_target when no newTargetIds supplied', () => {
    const sideswipeIr = parseOracleTextToIR('You may change any targets of target Arcane spell.', 'Sideswipe');
    expect(sideswipeIr.abilities[0].steps[0]?.kind).toBe('change_target');

    const deflectionIr = parseOracleTextToIR('Change the target of target spell with a single target.', 'Deflection');
    const state = makeState({
      battlefield: [
        perm('b1', 'p1', 'Grizzly Bears', 'Creature — Bear'),
        perm('b2', 'p2', 'Hill Giant', 'Creature — Giant'),
      ],
      stack: [
        {
          id: 'st_bolt',
          type: 'spell',
          controller: 'p2',
          targets: [{ id: 'b1', type: 'permanent' }],
          card: { id: 'c_bolt', name: 'Lightning Bolt', type_line: 'Instant' },
        },
      ],
    });

    // Without new target chosen yet -> must request player choice with changeTargetPhase: 'choose_new_target' preferring non-existing target b2
    const promptRes = applyOracleIRStepsToGameState(
      state,
      deflectionIr.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Deflection',
        targetSpellId: 'st_bolt',
        selectorContext: { targetSpellId: 'st_bolt' },
      } as any,
    );
    expect(promptRes.automationGaps.length).toBe(1);
    expect((promptRes.automationGaps[0] as any)?.metadata?.changeTargetPhase).toBe('choose_new_target');
    expect((promptRes.automationGaps[0] as any)?.metadata?.candidateTargetIds?.[0]).toBe('b2');

    // With chosenObjectIds: ['b2'] -> actually updates spell.targets to b2
    const applyRes = applyOracleIRStepsToGameState(
      state,
      deflectionIr.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Deflection',
        targetSpellId: 'st_bolt',
        selectorContext: { targetSpellId: 'st_bolt', chosenObjectIds: ['b2'] },
      } as any,
    );
    expect(applyRes.automationGaps).toHaveLength(0);
    expect((applyRes.state.stack as any[])[0].targets[0].id).toBe('b2');
  });

  it('Endless Detour: parses top-or-bottom owner choice and moves target stack spell to its owner\'s library', () => {
    const ir = parseOracleTextToIR(
      'The owner of target spell, nonland permanent, or card in a graveyard puts it on their choice of the top or bottom of their library.',
      'Endless Detour',
    );
    expect(ir.abilities[0].steps.length).toBeGreaterThan(0);
    expect(ir.abilities[0].steps[0]?.kind).toBe('move_zone');

    const state = makeState({
      stack: [
        {
          id: 'st_opt',
          type: 'spell',
          controller: 'p2',
          owner: 'p2',
          card: { id: 'c_opt', name: 'Opt', type_line: 'Instant', owner: 'p2' },
        },
      ],
    });
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Endless Detour',
        targetSpellId: 'st_opt',
        selectorContext: { targetSpellId: 'st_opt' },
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect((res.state.stack as any[]).length).toBe(0);
    const p2 = (res.state.players as any[]).find((p) => p.id === 'p2');
    expect((p2.library || []).some((c: any) => c.name === 'Opt')).toBe(true);
  });
});
