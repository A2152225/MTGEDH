import { describe, expect, it } from 'vitest';
import { clearAnsweredPlayerChoiceGaps } from '../src/state/modules/oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.js';

describe('AM-55 Wave 2: answered player_choice gap clearing', () => {
  it('clears player_choice gap when sourceId is stack item id vs permanent id if sourceName and raw match (case-insensitively)', () => {
    const state: any = {
      oracleAutomationGaps: [
        {
          id: 'g1',
          classification: 'player_choice',
          stepKind: 'opponent_may_cast_from_hand_copy_or_draw',
          reasonCode: 'player_choice_required',
          sourceId: 'perm-troi-1',
          sourceName: 'Cmdr. Troi, Outgoing Empath',
          raw: 'target opponent whose turn it is may cast a spell from their hand without paying its mana cost',
        },
      ],
    };
    clearAnsweredPlayerChoiceGaps(state, {
      sourceId: 'stack-item-999',
      sourceName: 'Cmdr. Troi, Outgoing Empath',
      oracleIrChoiceStepJson: JSON.stringify([
        { raw: 'Target opponent whose turn it is may cast a spell from their hand without paying its mana cost' },
      ]),
    });
    expect(state.oracleAutomationGaps).toEqual([]);
  });
});
