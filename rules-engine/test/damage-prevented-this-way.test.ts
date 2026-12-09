import { describe, expect, it } from 'vitest';

import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor.js';
import { collectOracleEffectSteps } from '../../server/src/state/modules/trigger-runtime-wiring.js';

describe('life equal to the damage prevented this way', () => {
  it('arms the life gain on a one-shot shield against the targeted creature', () => {
    const steps = collectOracleEffectSteps(
      'The next time target creature would deal damage this turn, prevent that damage. You gain life equal to the damage prevented this way.',
      'Awe Strike',
    );
    expect(steps.map((step) => step.kind)).toEqual(['prevent_damage', 'gain_life']);
    const p1 = 'p1' as PlayerID;
    const state = {
      players: [
        { id: p1, life: 40, hand: [], graveyard: [], exile: [] },
        { id: 'p2' as PlayerID, life: 40, hand: [], graveyard: [], exile: [] },
      ],
      battlefield: [
        { id: 'bear', controller: 'p2', card: { name: 'Grizzly Bears', type_line: 'Creature — Bear' } },
      ],
      stack: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'awe',
        sourceName: 'Awe Strike',
        sourceObjectType: 'spell',
        selectorContext: { chosenObjectIds: ['bear'] },
      }),
      { allowOptional: true },
    );
    const effects = ((result.state as any).damagePreventionEffects || []) as any[];
    expect(effects).toHaveLength(1);
    expect(String(effects[0]?.targetSourceId || '')).toBe('bear');
    expect(String(effects[0]?.followUps?.[0]?.text || '')).toMatch(/gain life equal to the damage prevented this way/i);
    expect((result.automationGaps || []).some((gap) => gap.reasonCode === 'unknown_amount')).toBe(false);
  });

  it('prevents damage dealt by creatures this turn and arms the life gain', () => {
    const steps = collectOracleEffectSteps(
      'Prevent all damage that would be dealt by creatures this turn. You gain life equal to the damage prevented this way.',
      'Chant of Vitu-Ghazi',
    );
    expect(steps.map((step) => step.kind)).toEqual(['prevent_damage', 'gain_life']);
    const p1 = 'p1' as PlayerID;
    const state = {
      players: [{ id: p1, life: 40, hand: [], graveyard: [], exile: [] }],
      battlefield: [],
      stack: [],
    } as unknown as GameState;
    const result = applyOracleIRStepsToGameState(
      state,
      steps,
      buildOracleIRExecutionContext({
        controllerId: p1,
        sourceId: 'chant',
        sourceName: 'Chant of Vitu-Ghazi',
        sourceObjectType: 'spell',
      }),
      { allowOptional: true },
    );
    const effects = ((result.state as any).damagePreventionEffects || []) as any[];
    expect(effects).toHaveLength(1);
    expect(effects[0]?.sourceLimit?.creature).toBe(true);
    expect(String(effects[0]?.followUps?.[0]?.text || '')).toMatch(/gain life/i);
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
  });
});
