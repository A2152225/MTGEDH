import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../../rules-engine/src/oracleIRParser.js';
import { applyOracleIRStepsToGameState } from '../../rules-engine/src/oracleIRExecutor.js';
import type { GameState, PlayerID } from '../../shared/src/index.js';

function makeBaseState(): GameState {
  const p1 = { id: 'p1' as PlayerID, name: 'P1', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  const p2 = { id: 'p2' as PlayerID, name: 'P2', life: 40, hand: [], graveyard: [], library: [], exile: [], battlefield: [] };
  return {
    id: 'test-am55-w3',
    format: 'commander',
    players: [p1, p2],
    zones: {
      p1: { hand: p1.hand, graveyard: p1.graveyard, library: p1.library, exile: p1.exile },
      p2: { hand: p2.hand, graveyard: p2.graveyard, library: p2.library, exile: p2.exile },
    },
    battlefield: [],
    stack: [],
    turnPlayer: 'p1',
    activePlayerIndex: 0,
    phase: 'precombatMain',
    step: 'main1',
    turnNumber: 1,
    startingLife: 40,
    life: { p1: 40, p2: 40 },
  } as unknown as GameState;
}

describe('AM-55 Wave 3: generic IR parser/executor automation-gap fixes', () => {
  it('lowers Tidings of War "If this spell was cast from a graveyard, amass Goblins 3 instead" into conditional (not player_choice)', () => {
    const ir = parseOracleTextToIR(
      "Amass Goblins 1. If this spell was cast from a graveyard, amass Goblins 3 instead. (To amass Goblins X, put X +1/+1 counters on an Army you control. It's also a Goblin. If you don't control an Army, create a 0/0 black Goblin Army creature token first.)",
      'Tidings of War',
    );
    const spellSteps = ir.abilities[0].steps;
    expect(spellSteps.some((s) => s.kind === 'player_choice')).toBe(false);
    expect(spellSteps.some((s) => s.kind === 'conditional' && /cast from a graveyard/i.test(String((s as any).condition?.raw || '')))).toBe(true);
  });

  it('parses and executes Alaundo the Seer "put a number of time counters on it equal to its mana value" on the exiled card', () => {
    const ir = parseOracleTextToIR(
      '{T}: Draw a card, then exile a card from your hand and put a number of time counters on it equal to its mana value.',
      'Alaundo the Seer',
    );
    const addStep = ir.abilities[0].steps.find((s) => s.kind === 'add_counter') as any;
    expect(addStep).toBeTruthy();
    expect(addStep.counter).toBe('time');
    expect(addStep.target?.text).toBe('it');

    const state = makeBaseState();
    const exiledCard: any = { id: 'ex-card-1', name: 'Divination', cmc: 3, mana_cost: '{2}{U}', type_line: 'Sorcery', counters: {} };
    (state.players[0] as any).exile.push(exiledCard);
    const res = applyOracleIRStepsToGameState(state, [addStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'alaundo-1',
      sourceName: 'Alaundo the Seer',
      lastMovedCards: [exiledCard],
    } as any);
    expect(res.automationGaps).toEqual([]);
    const afterExiled = ((res.state.players[0] as any).exile || []).find((c: any) => c.id === 'ex-card-1');
    expect(afterExiled?.counters?.time).toBe(3);
  });

  it('resolves Eye of Yawgmoth sacrificed creature power amount in look_choose_from_top', () => {
    const ir = parseOracleTextToIR(
      "{3}, {T}, Sacrifice a creature: Reveal a number of cards from the top of your library equal to the sacrificed creature's power. Put one into your hand and exile the rest.",
      'Eye of Yawgmoth',
    );
    const lookStep = ir.abilities[0].steps.find((s) => s.kind === 'look_choose_from_top')!;
    const state = makeBaseState();
    (state.players[0] as any).library.push(
      { id: 'l1', name: 'Plains', type_line: 'Basic Land' },
      { id: 'l2', name: 'Island', type_line: 'Basic Land' },
      { id: 'l3', name: 'Swamp', type_line: 'Basic Land' },
    );
    const res = applyOracleIRStepsToGameState(state, [lookStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'eye-1',
      sourceName: 'Eye of Yawgmoth',
      sacrificedPermanents: [{ id: 'sac-1', name: 'Grizzly Bears', power: '2', toughness: '2', card: { power: '2', toughness: '2' } }],
    } as any);
    expect(res.automationGaps.filter((g) => g.reasonCode === 'unknown_amount')).toEqual([]);
  });

  it('resolves Talara Bane creature card toughness in gain_life', () => {
    const ir = parseOracleTextToIR(
      "Target opponent reveals their hand. You choose a green or white creature card from it. You gain life equal to that creature card's toughness, then that player discards that card.",
      "Talara's Bane",
    );
    const gainStep = ir.abilities[0].steps.find((s) => s.kind === 'gain_life')!;
    const state = makeBaseState();
    const res = applyOracleIRStepsToGameState(state, [gainStep], {
      controllerId: 'p1' as PlayerID,
      sourceId: 'talara-1',
      sourceName: "Talara's Bane",
      lastMovedCards: [{ id: 'c1', name: 'Grizzly Bears', power: '2', toughness: '3', type_line: 'Creature — Bear' }],
    } as any);
    expect(res.automationGaps).toEqual([]);
    expect((res.state.players[0] as any).life).toBe(43);
  });

  it('shuffles library for Arachnus Spinner "If you search your library this way, shuffle" after search_named_card_from_zones', () => {
    const ir = parseOracleTextToIR(
      'Reach\nTap an untapped Spider you control: Search your graveyard and/or library for a card named Arachnus Web and put it onto the battlefield attached to target creature. If you search your library this way, shuffle.',
      'Arachnus Spinner',
    );
    const activated = ir.abilities.find((a) => a.type === 'activated')!;
    const state = makeBaseState();
    for (let i = 1; i <= 5; i++) {
      (state.players[0] as any).library.push({ id: 'lib-' + i, name: 'Forest', type_line: 'Basic Land — Forest' });
    }
    const res = applyOracleIRStepsToGameState(state, activated.steps, {
      controllerId: 'p1' as PlayerID,
      sourceId: 'spinner-1',
      sourceName: 'Arachnus Spinner',
    });
    expect(res.automationGaps).toEqual([]);
    expect(res.appliedSteps.some((s) => s.kind === 'shuffle_library')).toBe(true);
  });
});
