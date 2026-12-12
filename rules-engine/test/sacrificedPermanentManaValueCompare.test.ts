import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { evaluateExtendedConditionalClause } from '../src/oracleIRExecutorConditionalStepSupportExtended';

const controllerId = 'p1' as PlayerID;
const base = {
  raw: '',
  normalizedRaw: "it has mana value less than the sacrificed permanent's mana value",
  controllerId,
  lastActionOutcome: null,
  lastDiscardedCards: [],
  nextState: { players: [] } as any,
};

describe("it has mana value less than the sacrificed permanent's mana value", () => {
  it('is false when the search found nothing', () => {
    expect(evaluateExtendedConditionalClause({
      ...base,
      lastMovedCards: [],
      ctx: { controllerId, lastSacrificedPermanents: [{ manaValue: 3 }] },
    })).toBe(false);
  });

  it('compares the found card with the sacrificed permanent', () => {
    expect(evaluateExtendedConditionalClause({
      ...base,
      lastMovedCards: [{ name: 'Memnite', cmc: 0 }],
      ctx: { controllerId, lastSacrificedPermanents: [{ manaValue: 2 }] },
    })).toBe(true);
    expect(evaluateExtendedConditionalClause({
      ...base,
      lastMovedCards: [{ name: 'Colossus', card: { cmc: 7 } }],
      ctx: { controllerId, lastSacrificedPermanents: [{ card: { mana_value: 2 } }] },
    })).toBe(false);
  });
});
