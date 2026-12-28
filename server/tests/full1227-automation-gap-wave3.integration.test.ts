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
    id: 'test_full1227_ag_wave3',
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

describe('full_1227 automation_gap Wave 3 (counter_spell/exile stack target + unknown_amount)', () => {
  it("counter_spell (Fear of Impostors, Frilled Mystic, Ulamog's Nullifier) resolves stack target from chosenObjectIds when multiple spells are on stack", () => {
    const stack = [
      { id: 'st_1', type: 'spell', controller: 'p2', card: { id: 'sc_1', name: 'Opt', type_line: 'Instant' } },
      { id: 'st_2', type: 'spell', controller: 'p2', card: { id: 'sc_2', name: 'Giant Growth', type_line: 'Instant' } },
    ];
    const state = makeState({ stack });
    const ir = parseOracleTextToIR('When Fear of Impostors enters, counter target spell.', 'Fear of Impostors');
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Fear of Impostors',
        selectorContext: { chosenObjectIds: ['st_2'] },
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect((res.state.stack as any[]).map((s) => s.id)).toEqual(['st_1']);
  });

  it('Aven Interrupter: exile target spell resolves stack target from chosenObjectIds when multiple spells are on stack', () => {
    const stack = [
      { id: 'st_1', type: 'spell', controller: 'p2', card: { id: 'sc_1', name: 'Opt', type_line: 'Instant' } },
      { id: 'st_2', type: 'spell', controller: 'p2', card: { id: 'sc_2', name: 'Giant Growth', type_line: 'Instant' } },
    ];
    const state = makeState({ stack });
    const ir = parseOracleTextToIR('When Aven Interrupter enters, exile target spell.', 'Aven Interrupter');
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceName: 'Aven Interrupter',
        selectorContext: { chosenObjectIds: ['st_2'] },
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect((res.state.stack as any[]).map((s) => s.id)).toEqual(['st_1']);
  });

  it('Haunt the Network: sentence-level where X is propagates to both lose_life and gain_life', () => {
    const ir = parseOracleTextToIR(
      'Choose an opponent. Create two 1/1 colorless Thopter artifact creature tokens with flying. Then the chosen player loses X life and you gain X life, where X is the number of artifacts you control.',
      'Haunt the Network',
    );
    const state = makeState({
      battlefield: [perm('a1', 'p1', 'Sol Ring', 'Artifact')],
    });
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceName: 'Haunt the Network', targetPlayerId: 'p2' } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    // 1 Sol Ring + 2 created Thopter artifact tokens = 3 artifacts
    const p1 = res.state.players.find((p: any) => p.id === 'p1') as any;
    const p2 = res.state.players.find((p: any) => p.id === 'p2') as any;
    expect(p1.life).toBe(43);
    expect(p2.life).toBe(37);
  });

  it('Surrounded by Orcs + Fateful Tempest + Kaito: amassed Army power, milled total mana value, vote count, opponents who lost life', () => {
    // Surrounded by Orcs: amassed Army's power
    const stateArmy = makeState({
      battlefield: [
        perm('army1', 'p1', 'Orc Army', 'Creature — Orc Army', {
          power: 0,
          toughness: 0,
          counters: { '+1/+1': 3 },
          card: { power: '0', toughness: '0' },
        }),
      ],
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [] },
        {
          id: 'p2',
          name: 'P2',
          life: 40,
          hand: [],
          graveyard: [],
          library: [
            { id: 'm1', name: 'Swamp', type_line: 'Basic Land — Swamp', cmc: 0 },
            { id: 'm2', name: 'Murder', type_line: 'Instant', cmc: 3 },
            { id: 'm3', name: 'Doom Blade', type_line: 'Instant', cmc: 2 },
          ],
          exile: [],
        },
      ],
    });
    const millStep: any = {
      kind: 'mill',
      who: { kind: 'target_player' },
      amount: { kind: 'x' },
      whereX: { kind: 'where', raw: "the amassed Army's power" },
      raw: "then target player mills X cards, where X is the amassed Army's power",
    };
    const rArmy = applyOracleIRStepsToGameState(
      stateArmy,
      [millStep],
      { controllerId: 'p1', sourceName: 'Surrounded by Orcs', targetPlayerId: 'p2' } as any,
    );
    expect(rArmy.automationGaps).toHaveLength(0);
    expect((rArmy.state.players[1] as any).graveyard.length).toBe(3);

    // Fateful Tempest: total mana value of cards milled this way
    const dmgStep: any = {
      kind: 'deal_damage',
      target: { kind: 'raw', text: 'each opponent' },
      amount: { kind: 'reference_amount', raw: 'the total mana value of cards milled this way' },
      raw: 'then this permanent deals damage to each opponent equal to the total mana value of cards milled this way',
    };
    const rTempest = applyOracleIRStepsToGameState(
      stateArmy,
      [dmgStep],
      {
        controllerId: 'p1',
        sourceName: 'Fateful Tempest',
        lastMilledCards: [
          { id: 'm2', name: 'Murder', cmc: 3 },
          { id: 'm3', name: 'Doom Blade', cmc: 2 },
        ],
      } as any,
    );
    expect(rTempest.automationGaps).toHaveLength(0);
    expect((rTempest.state.players[1] as any).life).toBe(35);

    // Kaito, Bane of Nightmares: draw a card for each opponent who lost life this turn
    const stateKaito = makeState({
      lifeLostThisTurn: { p2: 2 },
      players: [
        {
          id: 'p1',
          name: 'P1',
          life: 40,
          hand: [],
          graveyard: [],
          library: [{ id: 'k1', name: 'Island', type_line: 'Basic Land — Island' }],
          exile: [],
        },
        { id: 'p2', name: 'P2', life: 38, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const kaitoDraw: any = {
      kind: 'draw',
      who: { kind: 'you' },
      amount: { kind: 'unknown', raw: 'a card for each opponent who lost life this turn' },
      raw: 'then draw a card for each opponent who lost life this turn',
    };
    const rKaito = applyOracleIRStepsToGameState(
      stateKaito,
      [kaitoDraw],
      { controllerId: 'p1', sourceName: 'Kaito, Bane of Nightmares' } as any,
    );
    expect(rKaito.automationGaps).toHaveLength(0);
    expect((rKaito.state.players[0] as any).hand.length).toBe(1);
  });

  it('Mindswipe + Overrule + Scrounging Skyray: undefined X resolves to 0 (CR 107.3b) and discard-triggered "that many" uses lastDiscardedCardCount', () => {
    const stateX = makeState();
    const overruleStep: any = { kind: 'gain_life', who: { kind: 'you' }, amount: { kind: 'x' }, raw: 'You gain X life' };
    const rOverrule = applyOracleIRStepsToGameState(
      stateX,
      [overruleStep],
      { controllerId: 'p1', sourceName: 'Overrule' } as any,
    );
    expect(rOverrule.automationGaps).toHaveLength(0);

    const mindswipeStep: any = {
      kind: 'deal_damage',
      target: { kind: 'raw', text: "that spell's controller" },
      amount: { kind: 'x' },
      raw: "this permanent deals X damage to that spell's controller",
    };
    const rMindswipe = applyOracleIRStepsToGameState(
      stateX,
      [mindswipeStep],
      { controllerId: 'p1', sourceName: 'Mindswipe', targetPlayerId: 'p2' } as any,
    );
    expect(rMindswipe.automationGaps).toHaveLength(0);

    // Scrounging Skyray: "put that many +1/+1 counters on this creature"
    const stateSky = makeState({
      battlefield: [perm('sky1', 'p1', 'Scrounging Skyray', 'Creature — Fish')],
    });
    const skyStep: any = {
      kind: 'add_counter',
      target: { kind: 'raw', text: 'this creature' },
      counter: '+1/+1',
      amount: { kind: 'reference_amount', raw: 'that many' },
      raw: 'put that many +1/+1 counters on this creature',
    };
    const rSky = applyOracleIRStepsToGameState(
      stateSky,
      [skyStep],
      { controllerId: 'p1', sourceId: 'sky1', sourceName: 'Scrounging Skyray', lastDiscardedCardCount: 2 } as any,
    );
    expect(rSky.automationGaps).toHaveLength(0);
    expect(((rSky.state.battlefield as any[])[0]).counters['+1/+1']).toBe(2);
  });
});
