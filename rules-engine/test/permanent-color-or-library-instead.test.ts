import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const TEXT = "Return target permanent to its owner's hand. If that permanent is red or green, put it on top of its owner's library instead.";

function board(colors: string[]): GameState {
  return {
    players: [
      { id: p1, hand: [], library: [{ id: 'p1-lib', name: 'Island', type_line: 'Basic Land — Island' }] },
      { id: p2, hand: [], library: [{ id: 'p2-lib', name: 'Forest', type_line: 'Basic Land — Forest' }] },
    ],
    battlefield: [
      {
        id: 'walker',
        name: 'Sweep Walker',
        controller: p2,
        owner: p2,
        type_line: 'Legendary Planeswalker — Sweep',
        colors,
        card: { id: 'walker-card', name: 'Sweep Walker', type_line: 'Legendary Planeswalker — Sweep', colors, owner: p2 },
      },
    ],
  } as unknown as GameState;
}

function run(colors: string[]) {
  const steps = parseOracleTextToIR(TEXT, 'Consign to Dream').abilities.flatMap((ability) => ability.steps || []);
  const ctx = buildOracleIRExecutionContext({
    controllerId: p1,
    sourceId: 'spell',
    sourceName: 'Consign to Dream',
    sourceObjectType: 'spell',
    targetPermanentId: 'walker',
    selectorContext: { targetPermanentId: 'walker', chosenObjectIds: ['walker'] },
  });
  return { steps, result: applyOracleIRStepsToGameState(board(colors), steps, ctx, { allowOptional: true }) };
}

describe('return a permanent, or its library top when it is red or green', () => {
  it('folds the library move as the replacement and bounces anything else', () => {
    const { steps, result } = run([]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.kind).toBe('conditional');
    expect((steps[0] as any).elseSteps[0].to).toBe('hand');
    expect((steps[0] as any).steps[0].to).toBe('library');
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const state = result.state as GameState;
    expect(state.battlefield?.some((perm) => perm.id === 'walker')).toBe(false);
    expect((state.players?.find((player) => player.id === p2)?.hand || []).map((card) => card.name)).toContain('Sweep Walker');
    expect((state.players?.find((player) => player.id === p2)?.library || [])[0]?.name).toBe('Forest');
  });

  it('puts a red permanent on top of its owner library instead of into that hand', () => {
    const { result } = run(['R']);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const state = result.state as GameState;
    const owner = state.players?.find((player) => player.id === p2);
    expect(state.battlefield?.some((perm) => perm.id === 'walker')).toBe(false);
    expect(owner?.hand || []).toEqual([]);
    expect(owner?.library?.[0]?.name).toBe('Sweep Walker');
  });
});
