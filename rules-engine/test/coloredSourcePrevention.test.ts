import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

const controllerId = 'p1' as PlayerID;

function prevention(text: string) {
  const steps = parseOracleTextToIR(text, 'Pilgrim').abilities.flatMap((ability) => ability.steps || []);
  return applyOracleIRStepsToGameState(asGameState({
    players: [{ id: controllerId, life: 40, library: [], hand: [], graveyard: [], exile: [] }],
    battlefield: [],
  }), steps, { controllerId, sourceId: 'pilgrim', sourceName: 'Pilgrim' });
}

describe('prevent the next damage from a colored source', () => {
  it('registers a one-shot red shield', () => {
    const result = prevention('The next time a red source of your choice would deal damage this turn, prevent that damage.');
    expect(result.automationGaps || []).toHaveLength(0);
    const shield = ((result.state as any).damagePreventionEffects || [])[0];
    expect(shield?.colors).toEqual(['R']);
    expect(shield?.consumeOnUse).toBe(true);
    expect(shield?.targetSourceId).toBe('*');
  });

  it('registers a one-shot black shield', () => {
    const result = prevention('The next time a black source of your choice would deal damage this turn, prevent that damage.');
    expect(result.automationGaps || []).toHaveLength(0);
    const shield = ((result.state as any).damagePreventionEffects || [])[0];
    expect(shield?.colors).toEqual(['B']);
    expect(shield?.consumeOnUse).toBe(true);
  });
});
