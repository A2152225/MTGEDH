import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

describe('put a counter on this creature', () => {
  it('puts the counter on the source when another creature was sacrificed', () => {
    const steps = collectOracleEffectSteps('Put a +1/+1 counter on this creature.', 'Scarland Thrinax');
    const p1 = 'p1' as PlayerID;
    const state = {
      players: [
        { id: p1, life: 40, hand: [], graveyard: [], exile: [] },
      ],
      battlefield: [
        {
          id: 'scarland',
          controller: p1,
          card: { id: 'scarland-card', name: 'Scarland Thrinax', type_line: 'Creature — Lizard', power: '2', toughness: '2' },
        },
        {
          id: 'bear',
          controller: p1,
          card: { name: 'Grizzly Bears', type_line: 'Creature — Bear', power: '2', toughness: '2' },
        },
      ],
      stack: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'scarland',
        sourceName: 'Scarland Thrinax',
        sourceObjectType: 'ability',
        selectorContext: { chosenObjectIds: ['bear'] },
      }),
      { allowOptional: true },
    );
    const source = ((result.state as GameState).battlefield || []).find((perm: any) => perm.id === 'scarland') as any;
    expect(Number(source?.counters?.['+1/+1'] || 0)).toBe(1);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'no_deterministic_target')).toBe(false);
  });
});
