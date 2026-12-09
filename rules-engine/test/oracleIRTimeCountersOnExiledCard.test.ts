import { describe, expect, it } from 'vitest';
import { tryApplyDistributeCountersAmong } from '../src/oracleIRExecutorBattlefieldAddCounterDistribute';

const step = {
  kind: 'add_counter' as const,
  counter: 'time',
  amount: { kind: 'reference_amount' as const, raw: 'its mana value' },
  target: { kind: 'raw' as const, text: 'it' },
  raw: 'put a number of time counters on it equal to its mana value',
};

function stateWithExile(card: any) {
  return {
    players: [{ id: 'p1', exile: [card], library: [], hand: [], graveyard: [] }],
    battlefield: [],
    zones: { p1: { exile: [card] } },
  } as any;
}

describe('time counters equal to the exiled card mana value', () => {
  it('puts that many time counters on the card just exiled', () => {
    const card = { id: 'bolt', name: 'Lightning Bolt', manaValue: 1, type_line: 'Instant', ownerId: 'p1' };
    const result = tryApplyDistributeCountersAmong(
      stateWithExile(card),
      step as any,
      { controllerId: 'p1', lastExiledCards: [card] } as any,
      { lastExiledCards: [card] },
    );
    expect(result?.applied).toBe(true);
    if (!result || result.applied !== true) return;
    const exile = (result.state as any).zones.p1.exile;
    expect(exile[0].counters.time).toBe(1);
  });

  it('finds the card exiled with the source when the step has no exile list', () => {
    const card = {
      id: 'bolt',
      name: 'Lightning Bolt',
      manaValue: 1,
      type_line: 'Instant',
      ownerId: 'p1',
      exiledWith: 'alaundo',
      exiledWithSourceId: 'alaundo',
    };
    const result = tryApplyDistributeCountersAmong(
      stateWithExile(card),
      step as any,
      { controllerId: 'p1', sourceId: 'alaundo' } as any,
      {},
    );
    expect(result?.applied).toBe(true);
    if (!result || result.applied !== true) return;
    expect((result.state as any).zones.p1.exile[0].counters.time).toBe(1);
  });

  it('applies with no counters when the exiled card has mana value 0', () => {
    const card = { id: 'plains', name: 'Plains', type_line: 'Basic Land — Plains', ownerId: 'p1' };
    const result = tryApplyDistributeCountersAmong(
      stateWithExile(card),
      step as any,
      { controllerId: 'p1' } as any,
      { lastExiledCards: [card] },
    );
    expect(result?.applied).toBe(true);
    if (!result || result.applied !== true) return;
    expect(result.state.players[0].exile[0].counters).toBeUndefined();
  });
});
