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
    id: 'test_full1227_nsc_wave3',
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

describe("full_1227 no_state_change Wave 3 (Eladamri reveal_hand conditional, Goblin Welder artifact swap, Gerrard's Hourglass Pendant graveyard return, Kathril keyword counters)", () => {
  it('Eladamri, Korvecdal: reveals a creature card from hand and puts it onto the battlefield', () => {
    const p1Hand = [
      { id: 'h1', name: 'Opt', type_line: 'Instant', owner: 'p1' },
      { id: 'h2', name: 'Craterhoof Behemoth', type_line: 'Creature — Beast', owner: 'p1' },
    ];
    const state = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [...p1Hand], graveyard: [], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const ir = parseOracleTextToIR(
      '{G}, {T}, Tap two untapped creatures you control: Reveal a card from your hand or the top card of your library. If you reveal a creature card this way, put it onto the battlefield. Activate only during your turn.',
      'Eladamri, Korvecdal',
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities.flatMap((a: any) => a.steps),
      { controllerId: 'p1', sourceName: 'Eladamri, Korvecdal' } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect((res.state.battlefield as any[]).some((p) => (p?.card?.name || p?.name) === 'Craterhoof Behemoth')).toBe(true);
  });

  it('Goblin Welder: sacrifices bound target artifact and returns bound graveyard artifact card to the battlefield', () => {
    const gyArt = { id: 'g_art', name: 'Wurmcoil Engine', type_line: 'Artifact Creature — Phyrexian Wurm', owner: 'p1' };
    const state = makeState({
      battlefield: [perm('bf_art', 'p1', 'Sol Ring', 'Artifact')],
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [gyArt], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const ir = parseOracleTextToIR(
      "{T}: Choose target artifact a player controls and target artifact card in that player's graveyard. If both targets are still legal as this ability resolves, that player simultaneously sacrifices the artifact and returns the artifact card to the battlefield.",
      'Goblin Welder',
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities.flatMap((a: any) => a.steps),
      {
        controllerId: 'p1',
        sourceName: 'Goblin Welder',
        targetPermanentId: 'bf_art',
        selectorContext: { targetPermanentId: 'bf_art', chosenObjectIds: ['bf_art', 'g_art'] },
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect((res.state.battlefield as any[]).some((p) => p.id === 'bf_art')).toBe(false);
    expect((res.state.battlefield as any[]).some((p) => (p?.card?.name || p?.name) === 'Wurmcoil Engine')).toBe(true);
  });

  it("Gerrard's Hourglass Pendant: returns artifact/creature/enchantment/land cards put into your graveyard from battlefield this turn tapped (and clean no-op when none)", () => {
    const diedCard = {
      id: 'g_died',
      name: 'Solemn Simulacrum',
      type_line: 'Artifact Creature — Golem',
      owner: 'p1',
      putIntoGraveyardFromBattlefieldTurn: 3,
      putIntoGraveyardTurn: 3,
      fromBattlefieldThisTurn: true,
    };
    const oldCard = { id: 'g_old', name: 'Opt', type_line: 'Instant', owner: 'p1' };
    const state = makeState({
      turnNumber: 3,
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [diedCard, oldCard], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const ir = parseOracleTextToIR(
      '{4}, {T}, Exile Gerrard\'s Hourglass Pendant: Return to the battlefield tapped all artifact, creature, enchantment, and land cards in your graveyard that were put there from the battlefield this turn.',
      "Gerrard's Hourglass Pendant",
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities.flatMap((a: any) => a.steps),
      { controllerId: 'p1', sourceName: "Gerrard's Hourglass Pendant" } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    const returned = (res.state.battlefield as any[]).find((p) => (p?.card?.name || p?.name) === 'Solemn Simulacrum');
    expect(returned).toBeDefined();
    expect(returned.tapped).toBe(true);

    // Empty case: 0 qualifying cards -> no automation gaps
    const emptyState = makeState();
    const resEmpty = applyOracleIRStepsToGameState(
      emptyState,
      ir.abilities.flatMap((a: any) => a.steps),
      { controllerId: 'p1', sourceName: "Gerrard's Hourglass Pendant" } as any,
    );
    expect(resEmpty.automationGaps).toHaveLength(0);
  });

  it('Kathril, Aspect Warper: puts keyword counters for each listed keyword on creature cards in your graveyard with no automation gaps', () => {
    const gyCreature = {
      id: 'g_kw',
      name: 'Vampire Nighthawk',
      type_line: 'Creature — Vampire Shaman',
      keywords: ['Flying', 'Deathtouch', 'Lifelink'],
      oracle_text: 'Flying, deathtouch, lifelink',
    };
    const kathril = perm('k_1', 'p1', 'Kathril, Aspect Warper', 'Legendary Creature — Nightmare Insect');
    const state = makeState({
      battlefield: [kathril],
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [gyCreature], library: [], exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const ir = parseOracleTextToIR(
      'When Kathril, Aspect Warper enters, put a flying counter on any creature you control if a creature card in your graveyard has flying. Repeat this process for first strike, double strike, deathtouch, hexproof, indestructible, lifelink, menace, reach, trample, and vigilance.',
      'Kathril, Aspect Warper',
    );
    const res = applyOracleIRStepsToGameState(
      state,
      ir.abilities.flatMap((a: any) => a.steps),
      { controllerId: 'p1', sourceId: 'k_1', sourceName: 'Kathril, Aspect Warper' } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    const updated = (res.state.battlefield as any[]).find((p) => p.id === 'k_1');
    expect(updated.counters['flying']).toBe(1);
    expect(updated.counters['deathtouch']).toBe(1);
    expect(updated.counters['lifelink']).toBe(1);
    expect(updated.counters['trample']).toBeUndefined();
  });
});
