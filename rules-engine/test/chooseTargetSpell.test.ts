import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

function board() {
  return {
    players: [
      { id: 'p1', life: 40, hand: [], library: [], graveyard: [], exile: [] },
      { id: 'p2', life: 40, hand: [], library: [], graveyard: [], exile: [] },
    ],
    battlefield: [{ id: 'bear', controller: 'p1', name: 'Bear', type_line: 'Creature — Bear' }],
    stack: [
      {
        id: 'spell-1',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        targets: ['bear'],
        card: { id: 'card-1', name: 'Shock', type_line: 'Instant', mana_cost: '{R}' },
      },
    ],
  } as any;
}

function run(text: string, name: string) {
  const ir = parseOracleTextToIR(text, name);
  const ability = (ir.abilities || []).find((entry: any) =>
    (entry.steps || []).some((step: any) => step.kind === 'choose_target_creature'),
  );
  return {
    steps: ability?.steps ?? [],
    result: applyOracleIRStepsToGameState(board(), ability?.steps ?? [], {
      controllerId: 'p1',
      sourceName: name,
      sourceId: 'src',
      targetSpellId: 'spell-1',
    }),
  };
}

describe('choose target spell', () => {
  it('uses the spell chosen at cast time', () => {
    const { steps, result } = run('Choose target spell.', 'Probe');
    expect(steps[0]?.kind).toBe('choose_target_creature');
    expect(result.automationGaps).toEqual([]);
    expect(result.log.some((line: string) => line.includes('spell-1'))).toBe(true);
    expect(result.log.some((line: string) => line.includes('bear'))).toBe(false);
  });

  it('uses the instant or sorcery spell chosen at cast time', () => {
    const { result } = run('Choose target instant or sorcery spell.', 'Split Decision');
    expect(result.automationGaps).toEqual([]);
    expect(result.log.some((line: string) => line.includes('spell-1'))).toBe(true);
  });
});
