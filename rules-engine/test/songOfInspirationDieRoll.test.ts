import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Oracle (Song of Inspiration): roll a d20 and add the chosen cards' mana value.
// 1-14 returns them. 15+ returns them and gains life equal to that same total.
const ORACLE = [
  'Choose up to two target permanent cards in your graveyard. Roll a d20 and add the total mana value of those cards.',
  '1\u201414 | Return those cards to your hand.',
  '15+ | Return those cards to your hand. You gain life equal to their total mana value.',
].join('\n');

function steps() {
  return parseOracleTextToIR(ORACLE, 'Song of Inspiration').abilities.flatMap((ability) => ability.steps || []);
}

function apply(die: number) {
  const state: any = {
    players: [
      { id: 'p1', life: 40, hand: [], library: [], graveyard: [
        { id: 'bear', name: 'Grizzly Bears', type_line: 'Creature \u2014 Bear', cmc: 2 },
        { id: 'elf', name: 'Llanowar Elves', type_line: 'Creature \u2014 Elf', cmc: 1 },
      ] },
      { id: 'p2', life: 40, hand: [], library: [], graveyard: [] },
    ],
    battlefield: [],
    stack: [],
  };
  return applyOracleIRStepsToGameState(
    state,
    steps() as any,
    {
      controllerId: 'p1',
      sourceName: 'Song of Inspiration',
      dieRollResult: die,
      selectorContext: { chosenObjectIds: ['bear', 'elf'] },
    } as any,
    { allowOptional: true },
  );
}

describe('Song of Inspiration d20 plus mana value', () => {
  it('parses the result table instead of always gaining life', () => {
    const parsed = steps() as any[];
    expect(parsed.map((step) => step.kind)).toEqual(['choose_target_creature', 'roll_die', 'die_roll_results']);
    expect(parsed[1].addTotalManaValueOfChosenCards).toBe(true);
    expect(parsed[2].results.map((band: any) => [band.min, band.max, band.steps.map((step: any) => step.kind)])).toEqual([
      [1, 14, ['move_zone']],
      [15, 999, ['move_zone', 'gain_life']],
    ]);
  });

  it('returns the cards and does not gain life when the d20 plus mana value is 14 or less', () => {
    const result = apply(10);
    expect(result.automationGaps).toEqual([]);
    expect(result.state.players.find((player: any) => player.id === 'p1').life).toBe(40);
    expect(result.state.players.find((player: any) => player.id === 'p1').hand.map((card: any) => card.id).sort()).toEqual(['bear', 'elf']);
    expect(result.state.players.find((player: any) => player.id === 'p1').graveyard).toHaveLength(0);
  });

  it('returns the cards and gains their total mana value when the result is 15 or more', () => {
    const result = apply(14);
    expect(result.automationGaps).toEqual([]);
    expect(result.state.players.find((player: any) => player.id === 'p1').life).toBe(43);
    expect(result.state.players.find((player: any) => player.id === 'p1').hand.map((card: any) => card.id).sort()).toEqual(['bear', 'elf']);
  });
});
