import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState, buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Oracle from mtg_data.db (Highly Illogical)
const ORACLE =
  'Kicker {1}{U} (You may pay an additional {1}{U} as you cast this spell.)\nCounter target spell with mana value 2 or less. If this spell was kicked, instead counter target spell.';

function steps() {
  return parseOracleTextToIR(ORACLE, 'Highly Illogical').abilities[0]?.steps ?? [];
}

function table(targetCmc: number) {
  return {
    players: [
      { id: 'p1', seat: 0, library: [], graveyard: [], exile: [], hand: [] },
      { id: 'p2', seat: 1, library: [], graveyard: [], exile: [], hand: [] },
    ],
    battlefield: [],
    stack: [
      {
        id: 'target_stack',
        type: 'spell',
        controller: 'p2',
        owner: 'p2',
        card: {
          id: 'target_card',
          name: 'Target Spell',
          type_line: 'Instant',
          cmc: targetCmc,
          mana_value: targetCmc,
        },
      },
    ],
  } as any;
}

describe('Highly Illogical kicked instead counter', () => {
  it('folds the kicked instead counter so the unkicked counter is the else branch', () => {
    const parsed = steps();
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.kind).toBe('conditional');
    const conditional = parsed[0] as { steps?: Array<{ kind?: string }>; elseSteps?: Array<{ kind?: string; raw?: string }> };
    expect(conditional.steps?.[0]?.kind).toBe('counter_spell');
    expect(conditional.elseSteps?.[0]?.kind).toBe('counter_spell');
    expect(String(conditional.elseSteps?.[0]?.raw || '')).toMatch(/mana value 2 or less/i);
  });

  it('counters a mana value 2 spell when unkicked and leaves a mana value 5 spell', () => {
    const parsed = steps();
    const cheap = applyOracleIRStepsToGameState(
      table(2),
      parsed,
      buildOracleIRExecutionContext({
        controllerId: 'p1',
        sourceName: 'Highly Illogical',
        sourceObjectType: 'spell',
        targetSpellId: 'target_stack',
        wasKicked: false,
      } as any),
      { allowOptional: true },
    );
    expect(cheap.state.stack).toEqual([]);
    expect(cheap.state.players.find((player: any) => player.id === 'p2')?.graveyard.map((card: any) => card.id)).toEqual(['target_card']);

    const expensive = applyOracleIRStepsToGameState(
      table(5),
      parsed,
      buildOracleIRExecutionContext({
        controllerId: 'p1',
        sourceName: 'Highly Illogical',
        sourceObjectType: 'spell',
        targetSpellId: 'target_stack',
        wasKicked: false,
      } as any),
      { allowOptional: true },
    );
    expect(expensive.state.stack.map((item: any) => item.id)).toEqual(['target_stack']);
    expect(expensive.state.players.find((player: any) => player.id === 'p2')?.graveyard).toEqual([]);
  });

  it('counters a mana value 5 spell when kicked', () => {
    const parsed = steps();
    const kicked = applyOracleIRStepsToGameState(
      table(5),
      parsed,
      buildOracleIRExecutionContext({
        controllerId: 'p1',
        sourceName: 'Highly Illogical',
        sourceObjectType: 'spell',
        targetSpellId: 'target_stack',
        wasKicked: true,
      } as any),
      { allowOptional: true },
    );
    expect(kicked.state.stack).toEqual([]);
    expect(kicked.state.players.find((player: any) => player.id === 'p2')?.graveyard.map((card: any) => card.id)).toEqual(['target_card']);
  });
});
