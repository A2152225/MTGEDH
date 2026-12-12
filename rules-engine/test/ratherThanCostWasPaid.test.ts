import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { evaluateExtendedConditionalClause } from '../src/oracleIRExecutorConditionalStepSupportExtended';

const controllerId = 'p1' as PlayerID;
const base = {
  raw: '',
  controllerId,
  lastActionOutcome: null,
  lastMovedCards: [],
  lastDiscardedCards: [],
  nextState: { players: [] } as any,
};

describe('If the {cost} cost was paid', () => {
  it('is false when the printed cost was paid', () => {
    expect(evaluateExtendedConditionalClause({
      ...base,
      normalizedRaw: 'the {1}{b} cost was paid',
      ctx: { controllerId, alternateCostPaid: false },
    })).toBe(false);
  });

  it('matches only the rather-than cost that was paid', () => {
    expect(evaluateExtendedConditionalClause({
      ...base,
      normalizedRaw: 'the {1}{b} cost was paid',
      ctx: { controllerId, alternateCostPaid: true, paidAlternateCostRaw: '{1}{B}' },
    })).toBe(true);
    expect(evaluateExtendedConditionalClause({
      ...base,
      normalizedRaw: 'the {2}{w}{w} cost was paid',
      ctx: { controllerId, alternateCostPaid: true, paidAlternateCostRaw: '{1}{B}' },
    })).toBe(false);
  });
});
