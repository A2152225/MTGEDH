import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import { buildLookChooseFromTopSelectionOptions } from '../../rules-engine/src/oracleIRExecutorPlayerLookChooseFromTopStep.js';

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
    id: 'test_full1227_ag_wave1',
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

describe('full_1227 automation_gap Wave 1 (rules-engine)', () => {
  it('Goblin Assassin: both-heads coin flip resolves cleanly with 0 sacrifices instead of unsupported_player_selector', () => {
    const state = makeState({
      battlefield: [
        perm('ga', 'p1', 'Goblin Assassin', 'Creature — Goblin Assassin'),
        perm('c2', 'p2', 'Grizzly Bears', 'Creature — Bear'),
      ],
    });
    const sacStep: any = {
      kind: 'sacrifice',
      who: { kind: 'raw', text: 'each player whose coin comes up tails' },
      what: { kind: 'raw', text: 'a creature' },
      raw: 'Each player whose coin comes up tails sacrifices a creature',
    };
    const res = applyOracleIRStepsToGameState(
      state,
      [sacStep],
      {
        controllerId: 'p1',
        sourceId: 'ga',
        sourceName: 'Goblin Assassin',
        lastCoinFlipsByPlayer: { p1: 'heads', p2: 'heads' },
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    expect(res.state.battlefield).toHaveLength(2);
  });

  it('Demonic Consultation: card with the chosen name matches chosenCardName and does not compile to a bogus subtype filter', () => {
    const lib = [
      { id: 'c1', name: 'Swamp', type_line: 'Basic Land — Swamp' },
      { id: 'c2', name: 'Dark Ritual', type_line: 'Instant' },
      { id: 'c3', name: 'Lightning Bolt', type_line: 'Instant' },
    ];
    const state = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: lib, exile: [] },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const step: any = {
      kind: 'look_choose_from_top',
      who: { kind: 'you' },
      amount: { kind: 'number', value: 3 },
      selectorText: 'card with the chosen name',
      destination: 'hand',
      optional: false,
      raw: 'reveal cards from the top of your library until you reveal a card with the chosen name. Put that card into your hand',
    };
    const opts = buildLookChooseFromTopSelectionOptions(
      state,
      step,
      {
        controllerId: 'p1',
        sourceName: 'Demonic Consultation',
        selectorContext: { chosenCardName: 'Dark Ritual' },
      } as any,
    );
    expect(opts).not.toBeNull();
    expect(opts!.selectableCardIds).toEqual(['c2']);
    expect(opts!.filter.subtypes).toBeUndefined();
  });

  it('Surgical Extraction / Extirpate: owner_of_referenced_object resolves owner from targeted graveyard card without explicit .owner field', () => {
    const state = makeState({
      players: [
        { id: 'p1', name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [] },
        {
          id: 'p2',
          name: 'P2',
          life: 40,
          hand: [{ id: 'p2_h1', name: 'Lightning Bolt', type_line: 'Instant' }],
          graveyard: [{ id: 'p2_gy1', name: 'Lightning Bolt', type_line: 'Instant' }],
          library: [{ id: 'p2_lib1', name: 'Lightning Bolt', type_line: 'Instant' }, { id: 'p2_lib2', name: 'Mountain', type_line: 'Basic Land — Mountain' }],
          exile: [],
        },
      ],
    });
    const ir = parseOracleTextToIR(
      "Choose target card in a graveyard other than a basic land card. Search its owner's graveyard, hand, and library for all cards with the same name as that card and exile them. Then that player shuffles.",
      'Extirpate',
    );
    const steps = ir.abilities[0].steps;
    const res = applyOracleIRStepsToGameState(
      state,
      steps,
      {
        controllerId: 'p1',
        sourceName: 'Extirpate',
        selectorContext: { chosenObjectIds: ['p2_gy1'] },
        interactivePlayerChoices: false,
      } as any,
    );
    expect(res.automationGaps).toHaveLength(0);
    const p2 = res.state.players.find((p: any) => p.id === 'p2') as any;
    expect((p2.exile || []).filter((c: any) => c.name === 'Lightning Bolt').length).toBe(3);
  });

  it("Illusionist's Gambit: removes and untaps all attacking creatures, and resolves cleanly as a no-op when 0 creatures are attacking", () => {
    const ir = parseOracleTextToIR(
      'Remove all attacking creatures from combat and untap them.',
      "Illusionist's Gambit",
    );
    const steps = ir.abilities[0].steps;

    // Case 1: 0 attacking creatures -> legal no-op, no automation gap
    const emptyCombat = makeState({
      battlefield: [perm('b1', 'p2', 'Grizzly Bears', 'Creature — Bear', { tapped: false })],
    });
    const resEmpty = applyOracleIRStepsToGameState(
      emptyCombat,
      steps,
      { controllerId: 'p1', sourceName: "Illusionist's Gambit" } as any,
    );
    expect(resEmpty.automationGaps).toHaveLength(0);

    // Case 2: 1 attacking tapped creature -> removed from combat and untapped
    const activeCombat = makeState({
      battlefield: [perm('a1', 'p2', 'Hill Giant', 'Creature — Giant', { attacking: 'p1', isAttacking: true, tapped: true })],
    });
    const resActive = applyOracleIRStepsToGameState(
      activeCombat,
      steps,
      { controllerId: 'p1', sourceName: "Illusionist's Gambit" } as any,
    );
    expect(resActive.automationGaps).toHaveLength(0);
    const giant = (resActive.state.battlefield as any[]).find((p) => p.id === 'a1');
    expect(giant.isAttacking).toBe(false);
    expect(giant.attacking).toBeUndefined();
    expect(giant.tapped).toBe(false);
  });

  it("turn_face_up linked exile (Summoner's Egg, Clone Shell, Grimoire Thief): turns linked face-down exiled cards face up and resolves cleanly when 0 are linked", () => {
    const irEgg = parseOracleTextToIR(
      "When this creature dies, turn the exiled card face up. If it's a creature card, put it onto the battlefield under your control.",
      "Summoner's Egg",
    );
    const eggSteps = irEgg.abilities[0].steps;

    // Case 1: no linked exiled card -> legal no-op (CR 607.2a), no automation gap
    const resNoExile = applyOracleIRStepsToGameState(
      makeState(),
      eggSteps,
      { controllerId: 'p1', sourceId: 'egg_1', sourceName: "Summoner's Egg" } as any,
    );
    expect(resNoExile.automationGaps).toHaveLength(0);

    // Case 2: linked face-down exiled card exists -> turned face up
    const stateWithExile = makeState({
      players: [
        {
          id: 'p1',
          name: 'P1',
          life: 40,
          hand: [],
          graveyard: [],
          library: [],
          exile: [
            {
              id: 'imprinted_1',
              name: 'Serra Angel',
              type_line: 'Creature — Angel',
              faceDown: true,
              exiledWithSourceId: 'egg_1',
            },
          ],
        },
        { id: 'p2', name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [] },
      ],
    });
    const resWithExile = applyOracleIRStepsToGameState(
      stateWithExile,
      [eggSteps[0]],
      { controllerId: 'p1', sourceId: 'egg_1', sourceName: "Summoner's Egg" } as any,
    );
    expect(resWithExile.automationGaps).toHaveLength(0);
    const p1 = resWithExile.state.players.find((p: any) => p.id === 'p1') as any;
    expect(p1.exile[0].faceDown).toBeUndefined();
  });
});
