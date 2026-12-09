import { describe, expect, it } from 'vitest';
import type { GameState, PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

const controllerId = 'p1' as PlayerID;

function sourceState(id: string, name: string): GameState {
  return asGameState({
    players: [{ id: controllerId, library: [], hand: [], graveyard: [] }],
    battlefield: [
      {
        id,
        name,
        controller: controllerId,
        owner: controllerId,
        type_line: 'Legendary Creature',
        card: { id: `${id}-card`, name, type_line: 'Legendary Creature' },
      },
    ],
  });
}

function counterSteps(text: string, name: string) {
  return parseOracleTextToIR(text, name).abilities.flatMap((ability) => ability.steps || []);
}

describe('printed short names mean this object', () => {
  it('puts a +1/+1 counter on Ashling when the text says Ashling', () => {
    const name = 'Ashling the Pilgrim';
    const steps = counterSteps('Put a +1/+1 counter on Ashling.', name);
    const counter = steps.find((step) => step.kind === 'add_counter');
    expect(String((counter as any)?.target?.text || '')).toMatch(/this permanent/i);
    const result = applyOracleIRStepsToGameState(sourceState('ashling', name), steps, {
      controllerId,
      sourceId: 'ashling',
      sourceName: name,
    });
    const ashling = (result.state?.battlefield || []).find((perm: any) => perm.id === 'ashling') as any;
    expect(Number(ashling?.counters?.['+1/+1'] || 0)).toBe(1);
  });

  it('puts two +1/+1 counters on Loki when the text says Loki', () => {
    const name = 'Loki Laufeyson';
    const steps = counterSteps('Put two +1/+1 counters on Loki.', name);
    const result = applyOracleIRStepsToGameState(sourceState('loki', name), steps, {
      controllerId,
      sourceId: 'loki',
      sourceName: name,
    });
    const loki = (result.state?.battlefield || []).find((perm: any) => perm.id === 'loki') as any;
    expect(Number(loki?.counters?.['+1/+1'] || 0)).toBe(2);
  });

  it('does not treat a creature type in the name as this object', () => {
    const steps = counterSteps('Put a +1/+1 counter on Goblin.', 'Goblin Grenade');
    const counter = steps.find((step) => step.kind === 'add_counter');
    expect(String((counter as any)?.target?.text || '')).not.toMatch(/this permanent/i);
  });
});
