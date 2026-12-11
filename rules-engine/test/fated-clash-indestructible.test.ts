import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const p2 = 'p2' as PlayerID;
const ORACLE = 'Target creature you control and target creature an opponent controls each gain indestructible until end of turn. Then destroy all creatures.';

function creature(id: string, controller: PlayerID, name: string) {
  return {
    id,
    name,
    controller,
    tapped: false,
    card: { id: `${id}-card`, name, type_line: 'Creature — Bear' },
  };
}

describe('two targeted creatures gain indestructible, then all creatures are destroyed', () => {
  it('leaves the two chosen creatures and destroys the others', () => {
    const ir = parseOracleTextToIR(ORACLE, 'Fated Clash');
    const steps = ir.abilities[0]?.steps || [];
    expect((steps[0] as any).abilities).toEqual(['indestructible']);

    const result = applyOracleIRStepsToGameState(asGameState({
      players: [{ id: p1 }, { id: p2 }],
      battlefield: [
        creature('bears', p1, 'Grizzly Bears'),
        creature('memnite', p1, 'Memnite'),
        creature('giant', p2, 'Hill Giant'),
        creature('opp-memnite', p2, 'Memnite'),
      ],
    }), steps, {
      controllerId: p1,
      sourceId: 'fated-clash',
      sourceName: 'Fated Clash',
      interactivePlayerChoices: false,
      selectorContext: { chosenObjectIds: ['bears', 'giant'] },
    });

    expect((result.automationGaps || []).map((gap) => `${gap.reasonCode}|${gap.raw}`)).toEqual([]);
    const names = ((result.state as any).battlefield as any[])
      .map((permanent) => permanent.card?.name || permanent.name)
      .sort();
    expect(names).toEqual(['Grizzly Bears', 'Hill Giant']);
  });
});
