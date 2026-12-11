import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Kianne, Dean of Substance: "Exile the top card of your library. If it's a land card,
// put it into your hand. Otherwise, put a study counter on it."
const EFFECT =
  "Exile the top card of your library. If it's a land card, put it into your hand. Otherwise, put a study counter on it.";

function steps() {
  return (parseOracleTextToIR(EFFECT, 'Kianne, Dean of Substance').abilities || []).flatMap(
    (ability) => ability.steps || [],
  );
}

const held = { id: 'held', name: 'Island', type_line: 'Basic Land — Island' };

function run(library: any[], bridge = false) {
  const start = {
    id: 'g',
    players: [
      { id: 'p1', life: 40, library: [], hand: [{ ...held }], exile: [], graveyard: [] },
      { id: 'p2', life: 40, library: [], hand: [], exile: [], graveyard: [] },
    ],
    battlefield: [{
      id: 'src',
      controller: 'p1',
      card: { name: 'Kianne, Dean of Substance', type_line: 'Legendary Creature — Elf Druid' },
    }],
    zones: {
      p1: { library: library.map((card) => ({ ...card })), hand: [{ ...held }], exile: [], graveyard: [] },
      p2: { library: [], hand: [], exile: [], graveyard: [] },
    },
  };
  return applyOracleIRStepsToGameState(start as any, steps() as any, {
    controllerId: 'p1',
    sourceId: 'src',
    sourceName: 'Kianne, Dean of Substance',
    currentStepIndex: 0,
    ...(bridge
      ? { serverBridge: { proposeTransitions: (transitions: readonly unknown[]) => ({ halt: false, ready: transitions }) } }
      : {}),
  } as any);
}

function names(cards: any[] | undefined): string[] {
  return (cards || []).map((card) => card.name);
}

describe('exile the top card, then put it into your hand when it is a land', () => {
  it('puts the exiled land into the hand on the player and on state.zones', () => {
    const plains = { id: 'plains', name: 'Plains', type_line: 'Basic Land — Plains' };
    const bear = { id: 'bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', manaValue: 2 };
    const result = run([plains, bear]);
    const player = (result.state.players || []).find((entry: any) => entry.id === 'p1') as any;
    const zones = (result.state as any).zones.p1;
    expect(result.automationGaps || []).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toEqual(['exile_top', 'move_zone']);
    expect(names(player.hand)).toEqual(['Island', 'Plains']);
    expect(names(zones.hand)).toEqual(['Island', 'Plains']);
    expect(names(player.exile)).toEqual([]);
    expect(names(zones.exile)).toEqual([]);
    expect(names(player.library)).toEqual(['Grizzly Bears']);
    expect(names(zones.library)).toEqual(['Grizzly Bears']);
  });

  it('keeps the exiled land when the server bridge drops lastExiledCards', () => {
    const plains = { id: 'plains', name: 'Plains', type_line: 'Basic Land — Plains' };
    const bear = { id: 'bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', manaValue: 2 };
    const result = run([plains, bear], true);
    const player = (result.state.players || []).find((entry: any) => entry.id === 'p1') as any;
    const zones = (result.state as any).zones.p1;
    expect(result.automationGaps || []).toEqual([]);
    expect(names(player.hand)).toEqual(['Island', 'Plains']);
    expect(names(zones.hand)).toEqual(['Island', 'Plains']);
    expect(names(player.exile)).toEqual([]);
    expect(names(zones.exile)).toEqual([]);
  });

  it('leaves a nonland in exile with a study counter', () => {
    const bear = { id: 'bear', name: 'Grizzly Bears', type_line: 'Creature — Bear', manaValue: 2 };
    const plains = { id: 'plains', name: 'Plains', type_line: 'Basic Land — Plains' };
    const result = run([bear, plains]);
    const player = (result.state.players || []).find((entry: any) => entry.id === 'p1') as any;
    const zones = (result.state as any).zones.p1;
    expect(result.automationGaps || []).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).not.toContain('move_zone');
    expect(names(player.hand)).toEqual(['Island']);
    expect(names(zones.hand)).toEqual(['Island']);
    expect(names(player.exile)).toEqual(['Grizzly Bears']);
    expect(names(zones.exile)).toEqual(['Grizzly Bears']);
    expect(player.exile[0].counters?.study).toBe(1);
    expect(zones.exile[0].counters?.study).toBe(1);
  });
});
