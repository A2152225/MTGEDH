import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// False Floor: "{2}, {T}, Exile this artifact: Exile all untapped creatures. Activate only as a sorcery."
const LINE = '{2}, {T}, Exile this artifact: Exile all untapped creatures. Activate only as a sorcery.';

function stepsOf(text: string) {
  return (parseOracleTextToIR(text, 'False Floor').abilities || []).flatMap((ability) => ability.steps || []);
}

function perm(id: string, name: string, typeLine: string, tapped = false) {
  return {
    id,
    controller: 'p1',
    owner: 'p1',
    tapped,
    card: { id, name, type_line: typeLine },
  };
}

function run(text: string) {
  const start = {
    id: 'g',
    players: [
      { id: 'p1', life: 40, library: [], hand: [], exile: [], graveyard: [] },
      { id: 'p2', life: 40, library: [], hand: [], exile: [], graveyard: [] },
    ],
    battlefield: [
      perm('floor', 'False Floor', 'Artifact'),
      perm('bears', 'Grizzly Bears', 'Creature — Bear'),
      perm('memnite', 'Memnite', 'Artifact Creature — Construct'),
      perm('giant', 'Hill Giant', 'Creature — Giant', true),
      perm('plains', 'Plains', 'Basic Land — Plains', true),
    ],
    zones: {
      p1: { library: [], hand: [], exile: [], graveyard: [] },
      p2: { library: [], hand: [], exile: [], graveyard: [] },
    },
  };
  return applyOracleIRStepsToGameState(start as any, stepsOf(text) as any, {
    controllerId: 'p1',
    sourceId: 'floor',
    sourceName: 'False Floor',
    currentStepIndex: 0,
  } as any);
}

function names(cards: any[] | undefined): string[] {
  return (cards || []).map((card) => card?.card?.name || card?.name).sort();
}

describe('exile all untapped creatures', () => {
  it('exiles untapped creatures and leaves tapped creatures, lands, and the source', () => {
    const result = run(LINE);
    const state = result.state as any;
    expect(result.automationGaps || []).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toEqual(['exile']);
    expect(names(state.battlefield)).toEqual(['False Floor', 'Hill Giant', 'Plains']);
    expect(state.battlefield.find((perm: any) => perm.id === 'giant').tapped).toBe(true);
    expect(names(state.players.find((player: any) => player.id === 'p1').exile)).toEqual(['Grizzly Bears', 'Memnite']);
  });

  it('still treats a real creature type as a subtype', () => {
    const result = run('Exile all Bear creatures.');
    const state = result.state as any;
    expect(names(state.battlefield)).toContain('Memnite');
    expect(names(state.battlefield)).not.toContain('Grizzly Bears');
    expect(names(state.players.find((player: any) => player.id === 'p1').exile)).toEqual(['Grizzly Bears']);
  });
});
