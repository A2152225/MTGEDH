import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

const text = "Will of the council — Choose target instant or sorcery spell. Starting with you, each player votes for denial or duplication. If denial gets more votes, counter the spell. If duplication gets more votes or the vote is tied, copy the spell. You may choose new targets for the copy.";

function board() {
  return {
    players: [
      { id: 'p1', life: 40, hand: [], library: [], graveyard: [], exile: [] },
      { id: 'p2', life: 40, hand: [], library: [], graveyard: [], exile: [] },
    ],
    battlefield: [],
    stack: [
      {
        id: 'spell-1',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: { id: 'card-1', name: 'Shock', type_line: 'Instant', mana_cost: '{R}' },
      },
    ],
  } as any;
}

function run(counts: Record<string, number>) {
  const ir = parseOracleTextToIR(text, 'Split Decision');
  const steps = (ir.abilities || []).flatMap((ability: any) => ability.steps || []);
  return applyOracleIRStepsToGameState(board(), steps, {
    controllerId: 'p1',
    sourceName: 'Split Decision',
    sourceId: 'src',
    targetSpellId: 'spell-1',
    voteChoiceCounts: counts,
  });
}

describe('vote result branches', () => {
  it('counters the spell when denial gets more votes', () => {
    const result = run({ denial: 2, duplication: 0 });
    const graveyard = result.state.players.find((player: any) => player.id === 'p2').graveyard;
    expect(result.automationGaps.map((gap: any) => gap.reasonCode)).toEqual([]);
    expect(graveyard.map((card: any) => card.id)).toEqual(['card-1']);
    expect((result.state.stack || []).map((item: any) => item.id)).not.toContain('spell-1');
  });

  it('does not counter the spell when the vote is tied', () => {
    const result = run({ denial: 1, duplication: 1 });
    const graveyard = result.state.players.find((player: any) => player.id === 'p2').graveyard;
    expect(graveyard).toEqual([]);
    expect((result.state.stack || []).some((item: any) => item.id === 'spell-1' || item.card?.id === 'card-1')).toBe(true);
    expect(result.automationGaps.some((gap: any) => String(gap.raw || '').includes('denial'))).toBe(false);
  });
});
