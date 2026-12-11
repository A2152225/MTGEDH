import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { asGameState } from './helpers/gameStateFixture';

const controllerId = 'p1' as PlayerID;
const opponentId = 'p2' as PlayerID;

const ORACLE = "X can't be 0.\nTarget spell's controller exiles it with X delay counters on it.\nAt the beginning of each of that player's upkeeps, if that card is exiled, remove a delay counter from it. If the card has no delay counters on it, the player puts it onto the stack as a copy of the original spell.";

describe('exile a spell with delay counters', () => {
  it('exiles the targeted spell with X delay counters instead of letting it resolve', () => {
    const ir = parseOracleTextToIR(ORACLE, "Ertai's Meddling");
    const step = ir.abilities.flatMap((ability) => ability.steps || []).find((entry) => entry.kind === 'move_zone');
    expect(step?.kind).toBe('move_zone');
    expect((step as { to?: string })?.to).toBe('exile');

    const result = applyOracleIRStepsToGameState(asGameState({
      players: [
        { id: controllerId, library: [], hand: [], graveyard: [], exile: [] },
        { id: opponentId, library: [], hand: [], graveyard: [], exile: [] },
      ],
      zones: {
        [opponentId]: { exile: [], graveyard: [], hand: [], library: [] },
      },
      battlefield: [],
      stack: [
        {
          id: 'stack-spell-1',
          name: 'Sweep Cub',
          controller: opponentId,
          owner: opponentId,
          type: 'spell',
          card: { id: 'cub-1', name: 'Sweep Cub', type_line: 'Creature — Bear' },
        },
      ],
    }), [step!], {
      controllerId,
      sourceId: 'ertai',
      targetSpellId: 'stack-spell-1',
      xValue: 2,
    });

    expect(result.automationGaps || []).toHaveLength(0);
    expect((result.state as any).stack || []).toHaveLength(0);
    const exile = (result.state as any).zones?.[opponentId]?.exile || [];
    expect(exile).toHaveLength(1);
    expect(exile[0]?.name).toBe('Sweep Cub');
    expect(exile[0]?.counters?.delay).toBe(2);
  });
});
