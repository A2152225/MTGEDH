import { describe, expect, it } from 'vitest';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Quoted from mtg_data.db cards.text WHERE is_token = 0.
const TRAUMATIZE = 'Target player mills half their library, rounded down.';
const KITSUNE_SENTENCE = 'Target opponent mills half their library, rounded up.';

function library(count: number, tag: string) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${tag}-${index}`,
    name: `Card ${index}`,
  }));
}

function stateWithLibrary(count: number) {
  return {
    players: [
      { id: 'p1', name: 'P1', hasLost: false, library: library(1, 'p1'), graveyard: [], hand: [] },
      { id: 'p2', name: 'P2', hasLost: false, library: library(count, 'p2'), graveyard: [], hand: [] },
    ],
    battlefield: [],
    stack: [],
  } as any;
}

function spellSteps(oracleText: string, name: string) {
  return parseOracleTextToIR(oracleText, name).abilities.flatMap((ability) => ability.steps || []);
}

function mill(oracleText: string, name: string, libraryCount: number) {
  return applyOracleIRStepsToGameState(stateWithLibrary(libraryCount), spellSteps(oracleText, name), {
    controllerId: 'p1',
    sourceId: 'spell',
    sourceName: name,
    sourceObjectType: 'spell',
    targetPlayerId: 'p2',
  });
}

describe('mill half their library', () => {
  it('rounds half of an odd library down', () => {
    const result = mill(TRAUMATIZE, 'Traumatize', 5);
    expect(result.skippedSteps.map((step) => step.kind)).not.toContain('mill');
    const player = (result.state.players as any[]).find((entry) => entry.id === 'p2');
    expect(player.library).toHaveLength(3);
    expect(player.graveyard).toHaveLength(2);
  });

  it('rounds half of an odd library up', () => {
    const result = mill(KITSUNE_SENTENCE, 'Kitsune Technique', 5);
    expect(result.skippedSteps.map((step) => step.kind)).not.toContain('mill');
    const player = (result.state.players as any[]).find((entry) => entry.id === 'p2');
    expect(player.library).toHaveLength(2);
    expect(player.graveyard).toHaveLength(3);
  });
});
