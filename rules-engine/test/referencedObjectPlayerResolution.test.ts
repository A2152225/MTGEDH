import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { resolvePlayers } from '../src/oracleIRExecutorPlayerUtils';

function makeFourPlayerState() {
  return {
    players: [
      { id: 'p_caster', name: 'Caster', seat: 0, hand: [], library: [{ id: 'lib1' }, { id: 'lib2' }], graveyard: [] },
      { id: 'p_victim', name: 'Victim', seat: 1, hand: [], library: [{ id: 'lib3' }], graveyard: [] },
      { id: 'p_other1', name: 'Other1', seat: 2, hand: [], library: [], graveyard: [] },
      { id: 'p_other2', name: 'Other2', seat: 3, hand: [], library: [], graveyard: [] },
    ],
    battlefield: [
      {
        id: 'perm_creature',
        controller: 'p_victim',
        owner: 'p_victim',
        card: {
          id: 'card1',
          name: 'My Creature',
          type_line: 'Creature',
          power: '2',
          toughness: '2',
        },
      },
    ],
  } as any;
}

describe('referenced object player resolution', () => {
  it('parses its controller as controller_of_referenced_object', () => {
    const ir = parseOracleTextToIR(
      'Target creature gets -2/-2 until end of turn. Its controller draws a card.',
      'Test Spell'
    );
    expect(ir.abilities[0]?.steps?.[1]).toMatchObject({
      kind: 'draw',
      who: { kind: 'controller_of_referenced_object' },
    });
  });

  it('resolves its controller from a targeted on-battlefield permanent in multiplayer', () => {
    const state = makeFourPlayerState();
    const ctx = buildOracleIRExecutionContext(
      {
        controllerId: 'p_caster',
        selectorContext: { chosenObjectIds: ['perm_creature'] },
      },
      { chosenObjectIds: ['perm_creature'] }
    );

    const players = resolvePlayers(state, { kind: 'controller_of_referenced_object' }, ctx);
    expect(players).toEqual(['p_victim']);
  });

  it('draws for the targeted permanent controller without guessing a lone opponent', () => {
    const text = 'Target creature gets -2/-2 until end of turn. Its controller draws a card.';
    const ir = parseOracleTextToIR(text, 'Test Spell');
    const steps = ir.abilities[0]?.steps ?? [];
    const start = makeFourPlayerState();
    const victimLibraryBefore = start.players[1].library.length;

    const result = applyOracleIRStepsToGameState(
      start,
      steps,
      buildOracleIRExecutionContext(
        {
          controllerId: 'p_caster',
          selectorContext: { chosenObjectIds: ['perm_creature'] },
        },
        { chosenObjectIds: ['perm_creature'] }
      ),
      { allowOptional: true }
    );

    expect(result.appliedSteps?.map((step) => step.kind)).toEqual(['modify_pt', 'draw']);
    expect(result.state.players[1].hand.length).toBe(1);
    expect(result.state.players[1].library.length).toBe(victimLibraryBefore - 1);
    expect(result.state.players[0].hand.length).toBe(0);
  });

  function counteredSpellState() {
    return {
      players: [
        { id: 'p1', name: 'P1', seat: 0, life: 40, library: [], hand: [], graveyard: [], exile: [] },
        {
          id: 'p2',
          name: 'P2',
          seat: 1,
          life: 40,
          library: [{ id: 'lib-a' }, { id: 'lib-b' }, { id: 'lib-c' }, { id: 'lib-d' }],
          hand: [],
          graveyard: [],
          exile: [],
        },
      ],
      battlefield: [],
      stack: [
        {
          id: 'spell-1',
          type: 'spell',
          controller: 'p2',
          owner: 'p2',
          card: { id: 'spell-card-1', name: 'Cultivate', type_line: 'Sorcery' },
        },
      ],
    } as any;
  }

  function runCounterFollowUp(oracleText: string, sourceName: string) {
    const ir = parseOracleTextToIR(oracleText, sourceName);
    const steps = ir.abilities[0]?.steps ?? [];
    return applyOracleIRStepsToGameState(
      counteredSpellState(),
      steps,
      buildOracleIRExecutionContext({
        controllerId: 'p1',
        sourceName,
        targetSpellId: 'spell-1',
        selectorContext: { targetSpellId: 'spell-1', chosenObjectIds: ['spell-1'] },
      }),
      { allowOptional: true },
    );
  }

  it('mills the countered spell controller', () => {
    const result = runCounterFollowUp(
      'Counter target spell. Its controller mills two cards.',
      'Psychic Strike',
    );
    const victim = result.state.players.find((player: any) => player.id === 'p2');
    expect(result.automationGaps).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toEqual(['counter_spell', 'mill']);
    expect(victim.library).toHaveLength(2);
    expect(victim.graveyard.map((card: any) => card.id)).toEqual(['spell-card-1', 'lib-a', 'lib-b']);
  });

  it('has the countered spell controller lose life', () => {
    const result = runCounterFollowUp(
      'Counter target spell. Its controller loses 2 life.',
      'Countersquall',
    );
    const victim = result.state.players.find((player: any) => player.id === 'p2');
    expect(result.automationGaps).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toEqual(['counter_spell', 'lose_life']);
    expect(victim.life).toBe(38);
  });

  it('deals damage to target spell controller equal to that spell mana value', () => {
    const state = counteredSpellState();
    state.stack[0].card.cmc = 3;
    state.stack[0].card.mana_value = 3;
    const ir = parseOracleTextToIR(
      "Parallectric Feedback deals damage to target spell's controller equal to that spell's mana value.",
      'Parallectric Feedback',
    );
    const result = applyOracleIRStepsToGameState(
      state,
      ir.abilities[0]?.steps ?? [],
      buildOracleIRExecutionContext({
        controllerId: 'p1',
        sourceName: 'Parallectric Feedback',
        targetSpellId: 'spell-1',
        selectorContext: { targetSpellId: 'spell-1', chosenObjectIds: ['spell-1'] },
      }),
      { allowOptional: true },
    );
    const victim = result.state.players.find((player: any) => player.id === 'p2');
    expect(result.automationGaps).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toContain('deal_damage');
    expect(victim.life).toBe(37);
  });

  it('deals damage to that spell controller', () => {
    const result = runCounterFollowUp(
      "Counter target spell. Ionize deals 2 damage to that spell's controller.",
      'Ionize',
    );
    const victim = result.state.players.find((player: any) => player.id === 'p2');
    expect(result.automationGaps).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toContain('deal_damage');
    expect(victim.life).toBe(38);
  });
});
