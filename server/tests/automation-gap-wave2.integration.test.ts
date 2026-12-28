import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';

function makeState(overrides: Record<string, any> = {}): any {
  return {
    turnNumber: 3,
    turnPlayer: 'p1',
    phase: 'precombatMain',
    step: 'MAIN1',
    players: [
      { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      { id: 'p2', name: 'P2', life: 40, hand: [{ id: 'h1', name: 'Island', type_line: 'Basic Land — Island' }], graveyard: [], library: [], exile: [] },
    ],
    zones: {
      p1: { hand: [], graveyard: [], library: [], exile: [] },
      p2: { hand: [{ id: 'h1', name: 'Island', type_line: 'Basic Land — Island' }], graveyard: [], library: [], exile: [] },
    },
    battlefield: [],
    stack: [],
    ...overrides,
  };
}

describe('Wave 2: damage target/amount and token/life unknown_amount automation gaps', () => {
  it('deals damage to target opponent chosen at random and target opponent or planeswalker (Knight Rampager, Scuttling Doom Engine)', () => {
    const irKnight = parseOracleTextToIR('When this creature dies, it deals 4 damage to target opponent chosen at random.', 'Knight Rampager');
    const resKnight = applyOracleIRStepsToGameState(
      makeState(),
      irKnight.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'k1', sourceName: 'Knight Rampager' } as any,
    );
    expect(resKnight.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect((resKnight.state.players[1] as any).life).toBe(36);

    const irDoom = parseOracleTextToIR('When this creature dies, it deals 6 damage to target opponent or planeswalker.', 'Scuttling Doom Engine');
    const resDoom = applyOracleIRStepsToGameState(
      makeState(),
      irDoom.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'd1', sourceName: 'Scuttling Doom Engine' } as any,
    );
    expect(resDoom.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect((resDoom.state.players[1] as any).life).toBe(34);
  });

  it('deals secondary damage to referenced creature/permanent controller (Heated Argument, Kami\'s Flare)', () => {
    const cr = {
      id: 'p2_cr1',
      controller: 'p2',
      owner: 'p2',
      card: { id: 'c1', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' },
    };
    const irHeated = parseOracleTextToIR(
      "Heated Argument deals 6 damage to target creature. Heated Argument also deals 2 damage to that creature's controller.",
      'Heated Argument',
    );
    const resHeated = applyOracleIRStepsToGameState(
      makeState({ battlefield: [cr] }),
      irHeated.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_heated', sourceName: 'Heated Argument', targetCreatureId: 'p2_cr1' } as any,
    );
    expect(resHeated.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect((resHeated.state.players[1] as any).life).toBe(38);

    const irKami = parseOracleTextToIR(
      "Kami's Flare deals 3 damage to target creature or planeswalker. Kami's Flare also deals 2 damage to that permanent's controller if you control a modified creature.",
      "Kami's Flare",
    );
    const modCr = {
      id: 'p1_mod',
      controller: 'p1',
      owner: 'p1',
      counters: { '+1/+1': 1 },
      card: { id: 'c_mod', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
    };
    const resKami = applyOracleIRStepsToGameState(
      makeState({ battlefield: [cr, modCr] }),
      irKami.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_kami', sourceName: "Kami's Flare", targetCreatureId: 'p2_cr1' } as any,
    );
    expect(resKami.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect(resKami.log.some((l: string) => l.includes('Dealt 2 damage'))).toBe(true);
  });

  it('deals damage to them, each foe, and himself (Clash of Elements, Khorvath\'s Fury, Sarkhan the Mad)', () => {
    const irFury = parseOracleTextToIR(
      "Khorvath's Fury deals damage to each foe equal to the number of cards in their hand.",
      "Khorvath's Fury",
    );
    const resFury = applyOracleIRStepsToGameState(
      makeState(),
      irFury.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_fury', sourceName: "Khorvath's Fury" } as any,
    );
    expect(resFury.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect((resFury.state.players[1] as any).life).toBe(39);

    const sarkhan = {
      id: 'perm_sarkhan',
      controller: 'p1',
      owner: 'p1',
      counters: { loyalty: 7 },
      card: { id: 'c_sark', name: 'Sarkhan the Mad', type_line: 'Legendary Planeswalker — Sarkhan', loyalty: '7' },
    };
    const irSark = parseOracleTextToIR(
      "0: Reveal the top card of your library and put it into your hand. Sarkhan the Mad deals damage to himself equal to that card's mana value.",
      'Sarkhan the Mad',
    );
    const resSark = applyOracleIRStepsToGameState(
      makeState({
        battlefield: [sarkhan],
        zones: {
          p1: { hand: [], graveyard: [], exile: [], library: [{ id: 'top1', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 4, mana_cost: '{3}{R}' }] },
          p2: { hand: [], graveyard: [], exile: [], library: [] },
        },
      }),
      irSark.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'perm_sarkhan', sourceName: 'Sarkhan the Mad' } as any,
    );
    expect(resSark.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
  });

  it('resolves milled-card mana value and devoured count damage amounts (Heretic\'s Punishment, Fateful Tempest, Voracious Dragon)', () => {
    const irHeretic = parseOracleTextToIR(
      "{3}{R}: Choose any target, then mill three cards. Heretic's Punishment deals damage to that permanent or player equal to the greatest mana value among the milled cards.",
      "Heretic's Punishment",
    );
    const resHeretic = applyOracleIRStepsToGameState(
      makeState({
        zones: {
          p1: {
            hand: [], graveyard: [], exile: [],
            library: [
              { id: 'l1', name: 'Opt', type_line: 'Instant', cmc: 1, mana_cost: '{U}' },
              { id: 'l2', name: 'Fireball', type_line: 'Sorcery', cmc: 5, mana_cost: '{4}{R}' },
              { id: 'l3', name: 'Mountain', type_line: 'Basic Land — Mountain', cmc: 0 },
            ],
          },
          p2: { hand: [], graveyard: [], exile: [], library: [] },
        },
      }),
      irHeretic.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'perm_hp', sourceName: "Heretic's Punishment", targetPlayerId: 'p2' } as any,
    );
    expect(resHeretic.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);
    expect((resHeretic.state.players[1] as any).life).toBe(35);

    const irVoracious = parseOracleTextToIR(
      'When this creature enters, it deals damage to any target equal to twice the number of Goblins it devoured.',
      'Voracious Dragon',
    );
    const resVoracious = applyOracleIRStepsToGameState(
      makeState({ battlefield: [{ id: 'vd1', controller: 'p1', owner: 'p1', devouredCount: 2, card: { id: 'c_vd', name: 'Voracious Dragon', type_line: 'Creature — Dragon' } }] }),
      irVoracious.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'vd1', sourceName: 'Voracious Dragon', targetPlayerId: 'p2' } as any,
    );
    expect(resVoracious.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);
    expect((resVoracious.state.players[1] as any).life).toBe(36);
  });

  it('resolves vote-count, for-each subtype/poison/revealed, and entered-this-turn token amounts', () => {
    const irTivit = parseOracleTextToIR(
      'For each bribery vote, create a Treasure token.',
      'Tivit, Seller of Secrets',
    );
    const resTivit = applyOracleIRStepsToGameState(
      makeState(),
      irTivit.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'tivit_1', sourceName: 'Tivit, Seller of Secrets', voteChoiceCounts: { bribery: 2, evidence: 1 } } as any,
    );
    expect(resTivit.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);
    expect(resTivit.state.battlefield.length).toBe(2);

    const irSewer = parseOracleTextToIR(
      'When this creature enters, create a 1/1 black Rat creature token with "This creature can\'t block." Then for each Rat you control, create a Wicked Role token attached to that Rat.',
      'Twisted Sewer-Witch',
    );
    const resSewer = applyOracleIRStepsToGameState(
      makeState(),
      irSewer.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'tsw_1', sourceName: 'Twisted Sewer-Witch' } as any,
    );
    expect(resSewer.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);

    const irCoord = parseOracleTextToIR(
      '{2}{R}{W}: Create X 1/1 colorless Pilot creature tokens, where X is the number of Mounts and/or Vehicles that entered the battlefield under your control this turn.',
      'Cloudspire Coordinator',
    );
    const resCoord = applyOracleIRStepsToGameState(
      makeState({
        battlefield: [{ id: 'v1', controller: 'p1', owner: 'p1', enteredThisTurn: true, card: { id: 'c_v1', name: 'Smuggler\'s Copter', type_line: 'Artifact — Vehicle' } }],
      }),
      irCoord.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'cc_1', sourceName: 'Cloudspire Coordinator' } as any,
    );
    expect(resCoord.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);
    expect(resCoord.state.battlefield.length).toBe(2);
  });

  it('resolves counter-count and snow-mana life gain amounts (Study the Classics, Search for Glory)', () => {
    const cr = {
      id: 'p1_cr1',
      controller: 'p1',
      owner: 'p1',
      counters: { '+1/+1': 3 },
      card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
    };
    const irStudy = parseOracleTextToIR(
      'You gain life equal to the number of +1/+1 counters on that creature.',
      'Study the Classics',
    );
    const resStudy = applyOracleIRStepsToGameState(
      makeState({ battlefield: [cr] }),
      irStudy.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_study', sourceName: 'Study the Classics', targetCreatureId: 'p1_cr1' } as any,
    );
    expect(resStudy.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);
    expect((resStudy.state.players[0] as any).life).toBe(43);

    const irGlory = parseOracleTextToIR(
      'You gain 1 life for each {S} spent to cast this spell.',
      'Search for Glory',
    );
    const resGlory = applyOracleIRStepsToGameState(
      makeState(),
      irGlory.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_glory', sourceName: 'Search for Glory', snowManaSpent: 2 } as any,
    );
    expect(resGlory.automationGaps.filter((g: any) => g.reasonCode === 'unknown_amount')).toEqual([]);
    expect((resGlory.state.players[0] as any).life).toBe(42);
  });
});

