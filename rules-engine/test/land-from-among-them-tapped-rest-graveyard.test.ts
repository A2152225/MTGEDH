import { describe, expect, it } from 'vitest';

import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor.js';
import { parseOracleTextToIR } from '../src/oracleIRParser.js';
import { asGameState } from './helpers/gameStateFixture';

const p1 = 'p1' as PlayerID;
const EFFECT = 'look at the top five cards of your library. Put a land card from among them onto the battlefield tapped and the rest into your graveyard.';

function library() {
  return [
    { id: 'plains', name: 'Plains', type_line: 'Basic Land — Plains', cmc: 0 },
    { id: 'bears', name: 'Grizzly Bears', type_line: 'Creature — Bear', cmc: 2 },
    { id: 'bolt', name: 'Lightning Bolt', type_line: 'Instant', cmc: 1 },
    { id: 'giant', name: 'Hill Giant', type_line: 'Creature — Giant', cmc: 4 },
    { id: 'island', name: 'Island', type_line: 'Basic Land — Island', cmc: 0 },
  ];
}

describe('put a land from among the looked cards onto the battlefield tapped', () => {
  it('puts one land tapped and the other looked cards into the graveyard', () => {
    const steps = parseOracleTextToIR(EFFECT, 'Hit It!').abilities.flatMap((ability) => ability.steps || []);
    const result = applyOracleIRStepsToGameState(asGameState({
      players: [{ id: p1, library: library(), graveyard: [] }],
      battlefield: [],
    }), steps, {
      controllerId: p1,
      sourceName: 'Hit It!',
      interactivePlayerChoices: false,
    }, { allowOptional: true });

    expect((result.automationGaps || []).map((gap) => gap.reasonCode)).toEqual([]);
    const battlefield = ((result.state as any).battlefield || []) as any[];
    const land = battlefield.find((permanent) => /plains|island/i.test(String(permanent.card?.name || permanent.name || '')));
    expect(land).toBeTruthy();
    expect(land.tapped).toBe(true);
    const graveyard = (((result.state as any).players[0].graveyard || []) as any[]).map((card) => card.name);
    expect(graveyard).toEqual(expect.arrayContaining(['Grizzly Bears', 'Lightning Bolt', 'Hill Giant']));
    expect(graveyard).not.toContain(land.card?.name || land.name);
  });
});
