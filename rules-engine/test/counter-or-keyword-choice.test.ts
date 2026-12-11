import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Flowstone Sculpture: "{2}, Discard a card: Put a +1/+1 counter on this creature or this
// creature gains flying, first strike, or trample. (This effect lasts indefinitely.)"
const EFFECT =
  '{2}, Discard a card: Put a +1/+1 counter on this creature or this creature gains flying, first strike, or trample. (This effect lasts indefinitely.)';

function steps() {
  return (parseOracleTextToIR(EFFECT, 'Flowstone Sculpture').abilities || []).flatMap(
    (ability) => ability.steps || [],
  );
}

function run(selectedModeIds: string[]) {
  const start = {
    id: 'g',
    players: [
      { id: 'p1', life: 40 },
      { id: 'p2', life: 40 },
    ],
    battlefield: [{
      id: 'src',
      controller: 'p1',
      card: { name: 'Flowstone Sculpture', type_line: 'Artifact Creature — Shapeshifter' },
      power: 1,
      toughness: 1,
      counters: {},
    }],
  };
  return applyOracleIRStepsToGameState(
    start as any,
    steps() as any,
    { controllerId: 'p1', sourceId: 'src', sourceName: 'Flowstone Sculpture' } as any,
    { selectedModeIds },
  );
}

describe('put a counter on this creature or this creature gains a keyword', () => {
  it('offers the counter and each keyword as one choice', () => {
    const step = steps()[0] as any;
    expect(step.kind).toBe('choose_mode');
    expect(step.minModes).toBe(1);
    expect(step.maxModes).toBe(1);
    expect(step.modes.map((mode: any) => mode.label)).toEqual([
      'Put a +1/+1 counter on this creature',
      'this creature gains flying',
      'this creature gains first strike',
      'this creature gains trample',
    ]);
    expect(step.modes[1].steps[0]).toMatchObject({
      kind: 'grant_temporary_ability',
      abilities: ['flying'],
      duration: 'indefinite',
    });
  });

  it('puts a +1/+1 counter on this creature when that mode is chosen', () => {
    const result = run(['Put a +1/+1 counter on this creature']);
    const sculpture = (result.state.battlefield || []).find((perm: any) => perm.id === 'src') as any;
    expect(result.automationGaps || []).toEqual([]);
    expect(sculpture.counters?.['+1/+1']).toBe(1);
    expect(sculpture.grantedAbilities || []).toEqual([]);
  });

  it('gains only the chosen keyword, and that keyword lasts indefinitely', () => {
    const result = run(['this creature gains flying']);
    const sculpture = (result.state.battlefield || []).find((perm: any) => perm.id === 'src') as any;
    expect(result.automationGaps || []).toEqual([]);
    expect(sculpture.counters?.['+1/+1'] || 0).toBe(0);
    expect(sculpture.grantedAbilities).toEqual(['flying']);
    expect(sculpture.temporaryEffects?.[0]?.expiresAt).toBe('leaves_battlefield');
    expect(sculpture.untilEndOfTurn).toBeUndefined();
  });
});
