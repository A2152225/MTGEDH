import { describe, it, expect } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

// Gap cards: "Otherwise" after a true "if it was a ... card" (Cling to Dust), "choose target creature card in
// your graveyard" + mana value vs domain (Bortuk Bonerattle), mana value vs unspent mana (Glissa Sunseeker).
const CLING = 'Exile target card from a graveyard. If it was a creature card, you gain 3 life. Otherwise, you draw a card.';
const BORTUK = 'Domain \u2014 When Bortuk Bonerattle enters, if you cast it, choose target creature card in your graveyard. Return that card to the battlefield if its mana value is less than or equal to the number of basic land types among lands you control. Otherwise, put it into your hand.';
const GLISSA = '{T}: Destroy target artifact if its mana value is equal to the amount of unspent mana you have.';

function steps(text: string, name: string): any[] {
  return (parseOracleTextToIR(text, name).abilities[0] as any).steps;
}
function state(extra: any = {}): any {
  const lib = [{ id: 'lib-0', name: 'Island', type_line: 'Basic Land \u2014 Island' }];
  return {
    players: [
      { id: 'p1', name: 'P1', seat: 0, life: 40, hand: [], graveyard: [], library: lib, exile: [], ...(extra.p1 || {}) },
      { id: 'p2', name: 'P2', seat: 1, life: 40, hand: [], graveyard: [], library: [], exile: [], ...(extra.p2 || {}) },
    ],
    battlefield: extra.battlefield || [], stack: [], turnPlayer: 'p1', priority: 'p1', manaPool: extra.manaPool,
  };
}
const p = (r: any, id: string) => r.state.players.find((x: any) => x.id === id);

describe('gap card conditions', () => {
  it('Cling to Dust: creature card gains 3 life and the Otherwise branch is false, not unsupported', () => {
    const r: any = applyOracleIRStepsToGameState(
      state({ p2: { graveyard: [{ id: 'g1', name: 'Bear', type_line: 'Creature \u2014 Bear' }] } }),
      steps(CLING, 'Cling to Dust'), { controllerId: 'p1', selectorContext: { chosenObjectIds: ['g1'] } } as any);
    expect(p(r, 'p1').life).toBe(43);
    expect(p(r, 'p1').hand).toHaveLength(0);
    expect(r.skippedSteps).toHaveLength(0);
    expect(r.automationGaps || []).toHaveLength(0);
  });

  it('Cling to Dust: noncreature card draws instead', () => {
    const r: any = applyOracleIRStepsToGameState(
      state({ p2: { graveyard: [{ id: 'g1', name: 'Shock', type_line: 'Instant' }] } }),
      steps(CLING, 'Cling to Dust'), { controllerId: 'p1', selectorContext: { chosenObjectIds: ['g1'] } } as any);
    expect(p(r, 'p1').life).toBe(40);
    expect(p(r, 'p1').hand.map((c: any) => c.id)).toEqual(['lib-0']);
  });

  const lands = [
    { id: 'f', controller: 'p1', owner: 'p1', name: 'Forest', type_line: 'Basic Land \u2014 Forest' },
    { id: 'i', controller: 'p1', owner: 'p1', name: 'Island', type_line: 'Basic Land \u2014 Island' },
  ];
  const bortuk = (mv: number) => applyOracleIRStepsToGameState(
    state({ p1: { graveyard: [{ id: 'g1', name: 'Bear', type_line: 'Creature \u2014 Bear', cmc: mv, mana_value: mv }] }, battlefield: lands }),
    steps(BORTUK, 'Bortuk Bonerattle'), { controllerId: 'p1', wasCast: true, selectorContext: { chosenObjectIds: ['g1'] } } as any) as any;

  it('Bortuk Bonerattle: mana value within domain count returns the chosen card to the battlefield', () => {
    const r = bortuk(2);
    expect(p(r, 'p1').graveyard).toHaveLength(0);
    expect(r.state.battlefield.some((x: any) => String(x?.card?.name || x?.name) === 'Bear')).toBe(true);
    expect(r.skippedSteps).toHaveLength(0);
  });

  it('Bortuk Bonerattle: mana value above domain count puts the card into hand', () => {
    const r = bortuk(3);
    expect(p(r, 'p1').hand.map((c: any) => c.id)).toEqual(['g1']);
    expect(r.state.battlefield).toHaveLength(2);
  });

  const glissa = (red: number) => applyOracleIRStepsToGameState(
    state({
      manaPool: { p1: { white: 0, blue: 0, black: 0, red, green: 0, colorless: 0 } },
      battlefield: [{ id: 'a1', controller: 'p2', owner: 'p2', name: 'Mind Stone', type_line: 'Artifact', card: { name: 'Mind Stone', type_line: 'Artifact', cmc: 2, mana_cost: '{2}' } }],
    }),
    steps(GLISSA, 'Glissa Sunseeker'), { controllerId: 'p1', targetPermanentId: 'a1', selectorContext: { chosenObjectIds: ['a1'] } } as any) as any;

  it('Glissa Sunseeker: destroys when mana value equals unspent mana', () => {
    const r = glissa(2);
    expect(r.state.battlefield).toHaveLength(0);
    expect(p(r, 'p2').graveyard.map((c: any) => c.name)).toEqual(['Mind Stone']);
  });

  it('Glissa Sunseeker: leaves it when unspent mana differs', () => {
    const r = glissa(1);
    expect(r.state.battlefield).toHaveLength(1);
    expect(r.skippedSteps).toHaveLength(0);
  });

  const symbiote = {
    id: 'venom', controller: 'p1', owner: 'p1', name: 'Venom, Deadly Devourer',
    type_line: 'Legendary Creature \u2014 Symbiote Villain', power: 3, toughness: 3,
    card: { name: 'Venom, Deadly Devourer', type_line: 'Legendary Creature \u2014 Symbiote Villain', power: '3', toughness: '3' },
  };
  const exiledBear = {
    id: 'g1', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '4',
    card: { name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '4' },
  };

  it("Venom: X +1/+1 counters equal the exiled card's toughness", () => {
    const text = "put X +1/+1 counters on target Symbiote, where X is the exiled card's toughness.";
    const r: any = applyOracleIRStepsToGameState(
      state({ battlefield: [symbiote] }),
      steps(text, 'Venom, Deadly Devourer'),
      {
        controllerId: 'p1',
        sourceId: 'venom',
        targetPermanentId: 'venom',
        selectorContext: { chosenObjectIds: ['venom'] },
        lastExiledCards: [exiledBear],
      } as any,
    );
    const counters = r.state.battlefield.find((perm: any) => perm.id === 'venom')?.counters || {};
    expect(counters['+1/+1']).toBe(4);
    expect(r.automationGaps || []).toHaveLength(0);
  });

  it('Yannik exile: one other creature leaves, two other creatures ask for a choice', () => {
    const exileText = 'exile another creature you control until this permanent leaves the battlefield';
    const bear = {
      id: 'bear', controller: 'p1', owner: 'p1', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: 2, toughness: 2,
      card: { name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2' },
    };
    const one: any = applyOracleIRStepsToGameState(
      state({ battlefield: [symbiote, bear] }),
      steps(exileText, 'Yannik, Scavenging Sentinel'),
      { controllerId: 'p1', sourceId: 'venom' } as any,
    );
    expect(one.state.battlefield.map((perm: any) => perm.id)).toEqual(['venom']);
    expect(one.automationGaps || []).toHaveLength(0);

    const memnite = {
      id: 'mem', controller: 'p1', owner: 'p1', name: 'Memnite', type_line: 'Artifact Creature \u2014 Construct', power: 1, toughness: 1,
      card: { name: 'Memnite', type_line: 'Artifact Creature \u2014 Construct', power: '1', toughness: '1' },
    };
    const two: any = applyOracleIRStepsToGameState(
      state({ battlefield: [symbiote, bear, memnite] }),
      steps(exileText, 'Yannik, Scavenging Sentinel'),
      { controllerId: 'p1', sourceId: 'venom' } as any,
    );
    expect(two.state.battlefield.map((perm: any) => perm.id).sort()).toEqual(['bear', 'mem', 'venom']);
    expect((two.automationGaps || []).some((gap: any) => gap.reasonCode === 'player_choice_required')).toBe(true);
  });

  it('Aetherkite: pay one or more energy parses as pay_energy, and that much uses the paid amount', () => {
    const text = 'you get {E}{E} (two energy counters). Then you may pay one or more {E}. When you do, this creature deals that much damage to each other creature.';
    const parsed = steps(text, 'Territorial Aetherkite');
    expect(parsed.some((step: any) => step.kind === 'pay_energy')).toBe(true);
    const kite = {
      id: 'kite', controller: 'p1', owner: 'p1', name: 'Territorial Aetherkite',
      type_line: 'Creature \u2014 Drake', power: 2, toughness: 2,
      card: { name: 'Territorial Aetherkite', type_line: 'Creature \u2014 Drake', power: '2', toughness: '2' },
    };
    const bear = {
      id: 'bear', controller: 'p1', owner: 'p1', name: 'Grizzly Bears',
      type_line: 'Creature \u2014 Bear', power: 2, toughness: 2,
      card: { name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', power: '2', toughness: '2' },
    };
    const damage = "this creature deals that much damage to each other creature.";
    const r: any = applyOracleIRStepsToGameState(
      state({ battlefield: [kite, bear] }),
      steps(damage, 'Territorial Aetherkite'),
      { controllerId: 'p1', sourceId: 'kite', referenceAmount: 2 } as any,
    );
    expect(r.automationGaps || []).toHaveLength(0);
    const marked = r.state.battlefield.find((perm: any) => perm.id === 'bear');
    const dealt = Number(marked?.damageMarked ?? marked?.damage ?? marked?.markedDamage ?? 0);
    expect(dealt).toBe(2);
  });

  it("Yannik: distributed counters equal the exiled creature's power", () => {
    const text = "distribute X +1/+1 counters among any number of target creatures, where X is the exiled creature's power.";
    const r: any = applyOracleIRStepsToGameState(
      state({ battlefield: [symbiote] }),
      steps(text, 'Yannik, Scavenging Sentinel'),
      {
        controllerId: 'p1',
        sourceId: 'yannik',
        targetPermanentId: 'venom',
        selectorContext: { chosenObjectIds: ['venom'] },
        lastExiledCards: [exiledBear],
      } as any,
    );
    const counters = r.state.battlefield.find((perm: any) => perm.id === 'venom')?.counters || {};
    expect(counters['+1/+1']).toBe(2);
    expect(r.automationGaps || []).toHaveLength(0);
  });
});
