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
    id: 'test_full1227_noop',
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

describe('full_1227 ok -> noop regressions (16 cards)', () => {
  it('creates tokens for multi-word / domain / permanent for-each clauses (9 token cards)', () => {
    const bf = [
      perm('src', 'p1', 'Bosco, Just a Bear', 'Legendary Creature — Bear', { card: { colors: ['G'] } }),
      perm('leg2', 'p1', 'Lena, Selfless Champion', 'Legendary Creature — Human Knight', { card: { colors: ['W'] } }),
      perm('vil', 'p1', 'Mysterio, Master of Illusion', 'Legendary Creature — Human Villain', { card: { colors: ['U'] } }),
      perm('multi', 'p1', 'Infinite Guideline Station', 'Legendary Artifact — Spacecraft', { colors: ['W', 'U', 'B', 'R', 'G'], card: { colors: ['W', 'U', 'B', 'R', 'G'] } }),
      perm('l1', 'p1', 'Plains', 'Basic Land — Plains'),
      perm('l2', 'p1', 'Island', 'Basic Land — Island'),
      perm('l3', 'p1', 'Swamp', 'Basic Land — Swamp'),
      perm('l4', 'p1', 'Mountain', 'Basic Land — Mountain'),
      perm('l5', 'p1', 'Forest', 'Basic Land — Forest'),
    ];

    // 1. Bosco, Just a Bear (3 legendary creatures)
    const irBosco = parseOracleTextToIR(
      'When Bosco enters, create a Food token for each legendary creature you control.',
      'Bosco, Just a Bear',
    );
    const resBosco = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irBosco.abilities[0].steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Bosco, Just a Bear' } as any);
    expect(resBosco.state.battlefield.length - bf.length).toBe(3);

    // 2. Great Desert Prospector (2 other creatures)
    const irProspector = parseOracleTextToIR(
      'When this creature enters, create a tapped Powerstone token for each other creature you control.',
      'Great Desert Prospector',
    );
    const resProspector = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irProspector.abilities[0].steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Great Desert Prospector' } as any);
    expect(resProspector.state.battlefield.length - bf.length).toBe(2);

    // 3. Herd Migration (Domain = 5 basic land types)
    const irHerd = parseOracleTextToIR(
      'Domain — Create a 3/3 green Beast creature token for each basic land type among lands you control.',
      'Herd Migration',
    );
    const resHerd = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irHerd.abilities[0].steps, { controllerId: 'p1', sourceId: 'spell_herd', sourceName: 'Herd Migration' } as any);
    expect(resHerd.state.battlefield.length - bf.length).toBe(5);

    // 4. Infinite Guideline Station (1 multicolored permanent)
    const irStation = parseOracleTextToIR(
      'When Infinite Guideline Station enters, create a tapped 2/2 colorless Robot artifact creature token for each multicolored permanent you control.',
      'Infinite Guideline Station',
    );
    const resStation = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irStation.abilities[0].steps, { controllerId: 'p1', sourceId: 'multi', sourceName: 'Infinite Guideline Station' } as any);
    expect(resStation.state.battlefield.length - bf.length).toBe(1);

    // 5. Lena, Selfless Champion (3 nontoken creatures)
    const irLena = parseOracleTextToIR(
      'When Lena enters, create a 1/1 white Soldier creature token for each nontoken creature you control.',
      'Lena, Selfless Champion',
    );
    const resLena = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irLena.abilities[0].steps, { controllerId: 'p1', sourceId: 'leg2', sourceName: 'Lena, Selfless Champion' } as any);
    expect(resLena.state.battlefield.length - bf.length).toBe(3);

    // 6. Myojin of Blooming Dawn (9 permanents you control)
    const irMyojin = parseOracleTextToIR(
      'Remove an indestructible counter from Myojin of Blooming Dawn: Create a 1/1 colorless Spirit creature token for each permanent you control.',
      'Myojin of Blooming Dawn',
    );
    const resMyojin = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irMyojin.abilities[0].steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Myojin of Blooming Dawn' } as any);
    expect(resMyojin.state.battlefield.length - bf.length).toBe(9);

    // 7. Mysterio, Master of Illusion (1 nontoken Villain)
    const irMysterio = parseOracleTextToIR(
      'When Mysterio enters, create a 3/3 blue Illusion Villain creature token for each nontoken Villain you control.',
      'Mysterio, Master of Illusion',
    );
    const resMysterio = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irMysterio.abilities[0].steps, { controllerId: 'p1', sourceId: 'vil', sourceName: 'Mysterio, Master of Illusion' } as any);
    expect(resMysterio.state.battlefield.length - bf.length).toBe(1);

    // 8. Phylath, World Sculptor (5 basic lands)
    const irPhylath = parseOracleTextToIR(
      'When Phylath enters, create a 0/1 green Plant creature token for each basic land you control.',
      'Phylath, World Sculptor',
    );
    const resPhylath = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irPhylath.abilities[0].steps, { controllerId: 'p1', sourceId: 'src', sourceName: 'Phylath, World Sculptor' } as any);
    expect(resPhylath.state.battlefield.length - bf.length).toBe(5);

    // 9. Spore Burst (Domain = 5 basic land types)
    const irSpore = parseOracleTextToIR(
      'Domain — Create a 1/1 green Saproling creature token for each basic land type among lands you control.',
      'Spore Burst',
    );
    const resSpore = applyOracleIRStepsToGameState(makeState({ battlefield: bf }), irSpore.abilities[0].steps, { controllerId: 'p1', sourceId: 'spell_spore', sourceName: 'Spore Burst' } as any);
    expect(resSpore.state.battlefield.length - bf.length).toBe(5);
  });

  it('cloaks the top card deterministically without player_choice_required (Unexplained Absence)', () => {
    const ir = parseOracleTextToIR(
      'For each player, exile up to one target nonland permanent that player controls. For each permanent exiled this way, its controller cloaks the top card of their library.',
      'Unexplained Absence',
    );
    const state = makeState({
      battlefield: [
        perm('p1_c', 'p1', 'Grizzly Bears', 'Creature — Bear'),
        perm('p2_c', 'p2', 'Hill Giant', 'Creature — Giant'),
      ],
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], exile: [], library: [{ id: 'p1_top', name: 'Forest', type_line: 'Basic Land — Forest' }] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], exile: [], library: [{ id: 'p2_top', name: 'Mountain', type_line: 'Basic Land — Mountain' }] },
      ],
    });
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceId: 'ua_1',
        sourceName: 'Unexplained Absence',
        interactivePlayerChoices: true,
        selectorContext: { chosenObjectIds: ['p1_c', 'p2_c'] },
      } as any,
    );
    expect(res.automationGaps).toEqual([]);
    expect(res.appliedSteps.length).toBe(2);
  });

  it('falls back to ctx.sourceId when putting a sticker on "it" without targetPermanentId (Last Voyage of the _____)', () => {
    const ir = parseOracleTextToIR(
      'When this enchantment enters, you may put a name sticker on it, then it becomes an Aura with enchant creature. Return a creature card from your graveyard to the battlefield and attach this Aura to it.',
      'Last Voyage of the _____',
    );
    const state = makeState({
      battlefield: [perm('lv_1', 'p1', 'Last Voyage of the _____', 'Enchantment')],
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], exile: [], graveyard: [{ id: 'gy_bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' }] },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], exile: [], graveyard: [] },
      ],
    });
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'lv_1', sourceName: 'Last Voyage of the _____', interactivePlayerChoices: false } as any,
      { allowOptional: true },
    );
    expect(res.automationGaps).toEqual([]);
    const lv = (res.state.battlefield as any[]).find((p) => p.id === 'lv_1');
    expect(Array.isArray(lv?.stickers) && lv.stickers.length).toBe(1);
  });

  it('handles "up to one target nonland permanent" exile cleanly with 0 or 1 bound target (The Spot, Living Portal)', () => {
    const ir = parseOracleTextToIR(
      'When The Spot enters, exile up to one target nonland permanent and up to one target nonland permanent card from a graveyard.',
      'The Spot, Living Portal',
    );
    const state = makeState({
      battlefield: [
        perm('spot_1', 'p1', 'The Spot, Living Portal', 'Legendary Creature — Human Scientist Villain'),
        perm('p2_art', 'p2', 'Sol Ring', 'Artifact'),
      ],
    });
    const resZero = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spot_1', sourceName: 'The Spot, Living Portal' } as any,
    );
    expect(resZero.automationGaps).toEqual([]);

    const resOne = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'spot_1', sourceName: 'The Spot, Living Portal', targetPermanentId: 'p2_art', selectorContext: { targetPermanentId: 'p2_art', chosenObjectIds: ['p2_art'] } } as any,
    );
    expect(resOne.automationGaps).toEqual([]);
    expect((resOne.state.battlefield as any[]).some((p) => p.id === 'p2_art')).toBe(false);
  });

  it('restricts to a single graveyard instead of recording player_choice_required when chosen cards span graveyards (Serene Remembrance)', () => {
    const ir = parseOracleTextToIR(
      "Shuffle Serene Remembrance and up to three target cards from a single graveyard into their owners' libraries.",
      'Serene Remembrance',
    );
    const state = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], library: [], exile: [], graveyard: [{ id: 'p1_g1', name: 'Plains', type_line: 'Basic Land — Plains' }, { id: 'p1_g2', name: 'Island', type_line: 'Basic Land — Island' }] },
        { id: 'p2', name: 'P2', life: 40, hand: [], library: [], exile: [], graveyard: [{ id: 'p2_g1', name: 'Mountain', type_line: 'Basic Land — Mountain' }] },
      ],
    });
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0].steps,
      {
        controllerId: 'p1',
        sourceId: 'sr_1',
        sourceName: 'Serene Remembrance',
        selectorContext: { chosenObjectIds: ['p1_g1', 'p2_g1', 'p1_g2'] },
      } as any,
    );
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).graveyard.length).toBe(0);
    expect((res.state.players[0] as any).library.length).toBe(2);
    expect((res.state.players[1] as any).graveyard.length).toBe(1);
  });

  it('handles "starting with you, each player chooses up to five permanents they control" and phase out rest (Disciple of Caelus Nin)', () => {
    const ir = parseOracleTextToIR(
      "When this creature enters, starting with you, each player chooses up to five permanents they control. All permanents other than this creature that weren't chosen this way phase out.",
      'Disciple of Caelus Nin',
    );
    const steps = ir.abilities.flatMap((a) => a.steps);
    const bf = [
      perm('disc', 'p1', 'Disciple of Caelus Nin', 'Creature — Human Wizard'),
      perm('p1_1', 'p1', 'Plains', 'Basic Land — Plains'),
      perm('p1_2', 'p1', 'Island', 'Basic Land — Island'),
      perm('p1_3', 'p1', 'Swamp', 'Basic Land — Swamp'),
      perm('p1_4', 'p1', 'Mountain', 'Basic Land — Mountain'),
      perm('p1_5', 'p1', 'Forest', 'Basic Land — Forest'),
      perm('p1_6', 'p1', 'Grizzly Bears', 'Creature — Bear'),
    ];
    const res = applyOracleIRStepsToGameState(
      makeState({ battlefield: bf }),
      steps,
      { controllerId: 'p1', sourceId: 'disc', sourceName: 'Disciple of Caelus Nin' } as any,
    );
    expect(res.automationGaps).toEqual([]);
    const phased = (res.state.battlefield as any[]).filter((p) => p.phasedOut === true);
    expect(phased.length).toBeGreaterThanOrEqual(1);
    expect(phased.some((p) => p.id === 'disc')).toBe(false);
  });

  it('handles starting with you each player may choose an artifact or enchantment you do not control and destroy chosen (Druid of Purification)', () => {
    const ir = parseOracleTextToIR(
      "When this creature enters, starting with you, each player may choose an artifact or enchantment you don't control. Destroy each permanent chosen this way.",
      'Druid of Purification',
    );
    const steps = ir.abilities.flatMap((a) => a.steps);
    const bf = [
      perm('druid', 'p1', 'Druid of Purification', 'Creature — Human Druid'),
      perm('p1_art', 'p1', 'Sol Ring', 'Artifact'),
      perm('p2_art', 'p2', 'Sweep Trinket', 'Artifact'),
      perm('p2_enc', 'p2', 'Sweep Enchantment', 'Enchantment'),
    ];
    const res = applyOracleIRStepsToGameState(
      makeState({ battlefield: bf }),
      steps,
      { controllerId: 'p1', sourceId: 'druid', sourceName: 'Druid of Purification', interactivePlayerChoices: false } as any,
      { allowOptional: true },
    );
    expect(res.automationGaps).toEqual([]);
    // p1's artifact is protected ("you don't control"); p2's artifact/enchantment destroyed
    expect((res.state.battlefield as any[]).some((p) => p.id === 'p1_art')).toBe(true);
    expect((res.state.battlefield as any[]).some((p) => p.id === 'p2_art')).toBe(false);
  });

  it('resolves Willowdusk counters accurately: 0 when 0 life gained/lost, max(gained, lost) when > 0 (Willowdusk, Essence Seer)', () => {
    const ir = parseOracleTextToIR(
      '{1}, {T}: Choose another target creature. Put a number of +1/+1 counters on it equal to the amount of life you gained this turn or the amount of life you lost this turn, whichever is greater. Activate only as a sorcery.',
      'Willowdusk, Essence Seer',
    );
    const bf = [
      perm('w1', 'p1', 'Willowdusk, Essence Seer', 'Legendary Creature — Dryad Druid'),
      perm('m1', 'p1', 'Memnite', 'Artifact Creature — Construct'),
    ];
    const resZero = applyOracleIRStepsToGameState(
      makeState({ battlefield: bf, lifeGainedThisTurn: { p1: 0 }, lifeLostThisTurn: { p1: 0 } }),
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'w1', sourceName: 'Willowdusk, Essence Seer', targetCreatureId: 'm1', targetPermanentId: 'm1' } as any,
    );
    expect(resZero.automationGaps).toEqual([]);
    expect(Number(((resZero.state.battlefield as any[]).find((p) => p.id === 'm1')?.counters || {})['+1/+1'] || 0)).toBe(0);

    const resGain = applyOracleIRStepsToGameState(
      makeState({ battlefield: bf, lifeGainedThisTurn: { p1: 4 }, lifeLostThisTurn: { p1: 2 } }),
      ir.abilities[0].steps,
      { controllerId: 'p1', sourceId: 'w1', sourceName: 'Willowdusk, Essence Seer', targetCreatureId: 'm1', targetPermanentId: 'm1' } as any,
    );
    expect(resGain.automationGaps).toEqual([]);
    expect(((resGain.state.battlefield as any[]).find((p) => p.id === 'm1')?.counters || {})['+1/+1']).toBe(4);
  });
});
