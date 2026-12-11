import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const CLAUSE = 'If the total mana value of the cards exiled this way is 13 or less, you may cast any number of spells from among those cards without paying their mana costs.';

describe('total mana value of the cards exiled this way', () => {
  it('treats an empty exile as zero, which is 13 or less', () => {
    const steps = parseOracleTextToIR(CLAUSE, 'Dance with Calamity').abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(asGameState({
      players: [{ id: p1, exile: [] }],
    }), steps, {
      controllerId: p1,
      sourceName: 'Dance with Calamity',
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    expect(result.appliedSteps.map((step) => step.kind)).toContain('grant_exile_permission');
  });

  it('does not open the cast when the exiled total is over the limit', () => {
    const steps = parseOracleTextToIR(CLAUSE, 'Dance with Calamity').abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(asGameState({
      players: [{ id: p1, exile: [] }],
    }), steps, {
      controllerId: p1,
      sourceName: 'Dance with Calamity',
      totalManaValueExiledThisWay: 14,
      interactivePlayerChoices: false,
    } as any, { allowOptional: true });

    expect(result.appliedSteps.map((step) => step.kind)).not.toContain('grant_exile_permission');
    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
  });
});
