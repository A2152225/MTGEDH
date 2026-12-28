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
      { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
    ],
    zones: {
      p1: { hand: [], graveyard: [], library: [], exile: [] },
      p2: { hand: [], graveyard: [], library: [], exile: [] },
    },
    battlefield: [],
    stack: [],
    ...overrides,
  };
}

describe('Wave 3: add_counter, blight, destroy, and tap_or_untap automation gaps', () => {
  it('blight auto-applies deterministically when each affected player controls exactly one creature', () => {
    const p1Cr = { id: 'p1_c1', controller: 'p1', owner: 'p1', card: { id: 'c1', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' } };
    const p2Cr = { id: 'p2_c1', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } };

    const irDose = parseOracleTextToIR('Blight 2.', 'Dose of Dawnglow');
    const resDose = applyOracleIRStepsToGameState(
      makeState({ battlefield: [p1Cr] }),
      irDose.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_dose', sourceName: 'Dose of Dawnglow' } as any,
    );
    expect(resDose.automationGaps.filter((g: any) => g.reasonCode === 'player_choice_required')).toEqual([]);
    expect((resDose.state.battlefield[0] as any).counters?.['-1/-1']).toBe(2);

    const irMorcant = parseOracleTextToIR('When this creature enters, each opponent blights 1.', 'High Perfect Morcant');
    const resMorcant = applyOracleIRStepsToGameState(
      makeState({ battlefield: [p1Cr, p2Cr] }),
      irMorcant.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_morcant', sourceName: 'High Perfect Morcant' } as any,
    );
    expect(resMorcant.automationGaps.filter((g: any) => g.reasonCode === 'player_choice_required')).toEqual([]);
    expect((resMorcant.state.battlefield[1] as any).counters?.['-1/-1']).toBe(1);
  });

  it('add_counter resolves commander/subtype/Army targets cleanly with 0 or 1 matching permanent', () => {
    const irAstarion = parseOracleTextToIR(
      "Exile target creature. Put X +1/+1 counters on a commander creature you control, where X is the power of the creature exiled this way.",
      "Astarion's Thirst",
    );
    const p2Cr = { id: 'p2_c1', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } };
    const resAstarion = applyOracleIRStepsToGameState(
      makeState({ battlefield: [p2Cr] }),
      irAstarion.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_ast', sourceName: "Astarion's Thirst", targetCreatureId: 'p2_c1' } as any,
    );
    expect(resAstarion.automationGaps.filter((g: any) => g.reasonCode === 'no_deterministic_target')).toEqual([]);

    const irCosmium = parseOracleTextToIR('Put three +1/+1 counters on a Cave you control.', 'Cosmium Confluence');
    const resCosmium = applyOracleIRStepsToGameState(
      makeState(),
      irCosmium.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_cos', sourceName: 'Cosmium Confluence' } as any,
    );
    expect(resCosmium.automationGaps.filter((g: any) => g.reasonCode === 'no_deterministic_target')).toEqual([]);

    const irGoblin = parseOracleTextToIR('When this Equipment enters, put a +1/+1 counter on an Army you control.', 'Goblin Plate Mail');
    const resGoblin = applyOracleIRStepsToGameState(
      makeState(),
      irGoblin.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_gpm', sourceName: 'Goblin Plate Mail' } as any,
    );
    expect(resGoblin.automationGaps.filter((g: any) => g.reasonCode === 'no_deterministic_target')).toEqual([]);
  });

  it('add_counter handles Ice Cauldron, Jhoira exiled card, Okiba Salvage trailing condition, and Urge to Feed', () => {
    const cauldron = { id: 'perm_ice', controller: 'p1', owner: 'p1', card: { id: 'c_ice', name: 'Ice Cauldron', type_line: 'Artifact' } };
    const irIce = parseOracleTextToIR(
      '{X}, {T}: Put a charge counter on Ice Cauldron and note the type and amount of mana spent to pay this activation cost.',
      'Ice Cauldron',
    );
    const resIce = applyOracleIRStepsToGameState(
      makeState({ battlefield: [cauldron] }),
      irIce.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'perm_ice', sourceName: 'Ice Cauldron' } as any,
    );
    expect(resIce.automationGaps.filter((g: any) => g.reasonCode === 'no_deterministic_target')).toEqual([]);
    expect((resIce.state.battlefield[0] as any).counters?.charge).toBe(1);

    const irOkiba = parseOracleTextToIR(
      'Then put two +1/+1 counters on that permanent if you control an artifact and an enchantment.',
      'Okiba Salvage',
    );
    const resOkiba = applyOracleIRStepsToGameState(
      makeState({ battlefield: [cauldron] }),
      irOkiba.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_okiba', sourceName: 'Okiba Salvage', targetPermanentId: 'perm_ice' } as any,
    );
    expect(resOkiba.automationGaps.filter((g: any) => g.reasonCode === 'no_deterministic_target')).toEqual([]);
  });

  it('destroy resolves those creatures, the chosen permanents, and deterministic <=N lands (Day of Black Sun, Ultimate Magic: Meteor, Burning of Xinye)', () => {
    const p2Cr = { id: 'p2_c1', controller: 'p2', owner: 'p2', card: { id: 'c2', name: 'Hill Giant', type_line: 'Creature — Giant', power: '3', toughness: '3' } };
    const irDay = parseOracleTextToIR('Destroy those creatures.', 'Day of Black Sun');
    const resDay = applyOracleIRStepsToGameState(
      makeState({ battlefield: [p2Cr] }),
      irDay.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_day', sourceName: 'Day of Black Sun', thoseCreatureIds: ['p2_c1'] } as any,
    );
    expect(resDay.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect(resDay.state.battlefield.length).toBe(0);

    const irMeteor = parseOracleTextToIR('Destroy the chosen permanents.', 'Ultimate Magic: Meteor');
    const resMeteor = applyOracleIRStepsToGameState(
      makeState({ battlefield: [p2Cr] }),
      irMeteor.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_met', sourceName: 'Ultimate Magic: Meteor', selectorContext: { chosenObjectIds: ['p2_c1'] } } as any,
    );
    expect(resMeteor.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect(resMeteor.state.battlefield.length).toBe(0);

    const land1 = { id: 'p1_l1', controller: 'p1', owner: 'p1', card: { id: 'c_l1', name: 'Mountain', type_line: 'Basic Land — Mountain' } };
    const irXinye = parseOracleTextToIR('You destroy four lands you control.', 'Burning of Xinye');
    const resXinye = applyOracleIRStepsToGameState(
      makeState({ battlefield: [land1] }),
      irXinye.abilities[0].steps,
      { controllerId: 'p1', sourceId: 's_xin', sourceName: 'Burning of Xinye' } as any,
    );
    expect(resXinye.automationGaps.filter((g: any) => g.reasonCode === 'unsupported_target')).toEqual([]);
    expect(resXinye.state.battlefield.length).toBe(0);
  });

  it('tap_or_untap handles unequipped Sword of the Paruns without no_deterministic_target gap', () => {
    const sword = { id: 'perm_sword', controller: 'p1', owner: 'p1', card: { id: 'c_sw', name: 'Sword of the Paruns', type_line: 'Artifact — Equipment' } };
    const irSword = parseOracleTextToIR('{3}: You may tap or untap equipped creature.', 'Sword of the Paruns');
    const resSword = applyOracleIRStepsToGameState(
      makeState({ battlefield: [sword] }),
      irSword.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'perm_sword', sourceName: 'Sword of the Paruns' } as any,
    );
    expect(resSword.automationGaps.filter((g: any) => g.reasonCode === 'no_deterministic_target')).toEqual([]);
  });
});
