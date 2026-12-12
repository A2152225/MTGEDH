import { describe, expect, it } from 'vitest';

import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';

// Oracle (Rending Vines): Destroy target artifact or enchantment if its mana
// value is less than or equal to the number of cards in your hand. Draw a card.
const ORACLE =
  'Destroy target artifact or enchantment if its mana value is less than or equal to the number of cards in your hand.\nDraw a card.';

function apply(handSize: number, manaValue: number) {
  const hand = Array.from({ length: handSize }, (_, index) => ({
    id: `hand-${index}`,
    name: 'Island',
    type_line: 'Basic Land — Island',
  }));
  const state: any = {
    players: [
      {
        id: 'p1',
        life: 40,
        hand,
        library: [{ id: 'lib-0', name: 'Forest', type_line: 'Basic Land — Forest' }],
        graveyard: [],
      },
      { id: 'p2', life: 40, hand: [], library: [], graveyard: [] },
    ],
    battlefield: [{
      id: 'art',
      controller: 'p2',
      owner: 'p2',
      name: 'Mind Stone',
      type_line: 'Artifact',
      card: { name: 'Mind Stone', type_line: 'Artifact', mana_cost: `{${manaValue}}`, cmc: manaValue },
    }],
    stack: [],
  };
  const steps = parseOracleTextToIR(ORACLE, 'Rending Vines').abilities.flatMap((ability) => ability.steps || []);
  return applyOracleIRStepsToGameState(
    state,
    steps as any,
    {
      controllerId: 'p1',
      sourceName: 'Rending Vines',
      targetPermanentId: 'art',
      selectorContext: { chosenObjectIds: ['art'], targetPermanentId: 'art' },
    } as any,
    { allowOptional: true },
  );
}

describe('Rending Vines mana value versus hand size', () => {
  it('destroys the artifact when its mana value is within the hand size, then draws', () => {
    const result = apply(2, 2);
    expect(result.automationGaps).toEqual([]);
    expect(result.state.battlefield).toHaveLength(0);
    expect(result.state.players.find((player: any) => player.id === 'p2').graveyard.map((card: any) => card.name)).toEqual(['Mind Stone']);
    expect(result.state.players.find((player: any) => player.id === 'p1').hand).toHaveLength(3);
  });

  it('leaves the artifact when its mana value is above the hand size, then draws', () => {
    const result = apply(1, 2);
    expect(result.automationGaps).toEqual([]);
    expect(result.state.battlefield).toHaveLength(1);
    expect(result.state.players.find((player: any) => player.id === 'p1').hand).toHaveLength(2);
  });
});
