import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';

// AM-17: X arithmetic, counters removed as a cost, life compound lists and Role reminder pruning.
function stepsOf(text: string): any[] {
  return parseOracleTextToIR(text).abilities.flatMap((ability: any) => ability.steps);
}

function makeState(): any {
  const lib = (owner: string) => Array.from({ length: 8 }, (_, i) => ({ id: owner + '_l' + i, name: 'Card ' + i, type_line: 'Instant', owner }));
  return {
    players: ['p1', 'p2'].map(id => ({
      id, name: id, life: 40, seat: 0, hand: [], graveyard: [], exile: [], library: lib(id), counters: {},
      manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 },
    })),
    battlefield: [{ id: 'src', name: 'Source', controller: 'p1', owner: 'p1', type_line: 'Artifact', counters: {} }],
    turnOrder: ['p1', 'p2'],
  };
}

function lifeOf(state: any, id: string): number {
  return state.players.find((p: any) => p.id === id).life;
}

describe('AM-17 quantity resolution (rules-engine executor)', () => {
  it('resolves "half X, rounded down" and "twice X" from the announced X', () => {
    const half = applyOracleIRStepsToGameState(makeState(), stepsOf('You gain half X life, rounded down.'), {
      controllerId: 'p1', sourceId: 'src', sourceName: 'Source', xValue: 7,
    } as any);
    expect(lifeOf(half.state, 'p1')).toBe(43);
    const twice = applyOracleIRStepsToGameState(makeState(), stepsOf('Target opponent loses twice X life.'), {
      controllerId: 'p1', sourceId: 'src', sourceName: 'Source', xValue: 3, targetOpponentId: 'p2', selectorContext: { targetOpponentId: 'p2' },
    } as any);
    expect(lifeOf(twice.state, 'p2')).toBe(34);
  });

  it('resolves "X plus 3" from the announced X', () => {
    const result = applyOracleIRStepsToGameState(makeState(), stepsOf('You gain X life, where X is X plus 3.'), {
      controllerId: 'p1', sourceId: 'src', sourceName: 'Source', xValue: 2,
    } as any);
    expect(lifeOf(result.state, 'p1')).toBe(45);
  });

  it('scales an inner amount for "three times this creature\'s power"', () => {
    const state = makeState();
    state.battlefield[0] = { id: 'src', name: 'Source', controller: 'p1', owner: 'p1', type_line: 'Artifact Creature — Golem', basePower: 2, baseToughness: 2, power: 2, toughness: 2, counters: {} };
    const result = applyOracleIRStepsToGameState(state, stepsOf('You gain X life, where X is three times this creature\'s power.'), {
      controllerId: 'p1', sourceId: 'src', sourceName: 'Source',
    } as any);
    expect(lifeOf(result.state, 'p1')).toBe(46);
  });

  it('draws per land for "Sacrifice X lands. For each land sacrificed this way, draw a card."', () => {
    const state = makeState();
    state.battlefield.push(
      { id: 'l1', name: 'Plains', controller: 'p1', owner: 'p1', type_line: 'Basic Land — Plains', counters: {} },
      { id: 'l2', name: 'Plains', controller: 'p1', owner: 'p1', type_line: 'Basic Land — Plains', counters: {} },
    );
    const result = applyOracleIRStepsToGameState(state, stepsOf('Sacrifice X lands. For each land sacrificed this way, draw a card.'), {
      controllerId: 'p1', sourceId: 'src', sourceName: 'Source', xValue: 2,
    } as any);
    expect((result.state.battlefield as any[]).map((p) => p.id)).toEqual(['src']);
    expect(result.state.players.find((p: any) => p.id === 'p1')!.hand).toHaveLength(2);
    expect(result.skippedSteps ?? []).toHaveLength(0);
  });

  it('reads counters removed as a cost for "the number of counters removed this way"', () => {
    const result = applyOracleIRStepsToGameState(makeState(),
      stepsOf('You gain X life, where X is the number of elixir counters removed this way.'), {
        controllerId: 'p1', sourceId: 'src', sourceName: 'Source', countersRemovedThisWay: 4,
      } as any);
    expect(lifeOf(result.state, 'p1')).toBe(44);
  });

  it('keeps every action of "each player loses X life, discards X cards, ..." and carries the subject', () => {
    const steps = stepsOf('Each player loses X life, discards X cards, sacrifices X creatures of their choice, then sacrifices X lands of their choice.');
    expect(steps.map(step => step.kind)).toEqual(['lose_life', 'discard', 'sacrifice', 'sacrifice']);
    expect(steps.every(step => step.who?.kind === 'each_player')).toBe(true);
    const smallpox = stepsOf('Each player loses 1 life, discards a card, sacrifices a creature, then sacrifices a land.');
    expect(smallpox.map(step => step.kind)).toEqual(['lose_life', 'discard', 'sacrifice', 'sacrifice']);
    expect(smallpox.filter(step => step.kind === 'sacrifice').every(step => step.who?.kind === 'each_player')).toBe(true);
  });

  it('prunes the short Role reminder so its token text is not executed as a spell step', () => {
    const steps = stepsOf('Create a Wicked Role token attached to target creature you control. (If you control another Role on it, put that one into the graveyard. Enchanted creature gets +1/+1. When this token is put into a graveyard, each opponent loses 1 life.)');
    expect(steps.some(step => step.kind === 'lose_life')).toBe(false);
    expect(steps.some(step => step.kind === 'create_token')).toBe(true);
  });
});
