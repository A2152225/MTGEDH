import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { resolveOracleQuantity } from '../src/oracleIRExecutorResolveQuantity';

const controllerId = 'p1' as PlayerID;

describe('mana value of cards discarded to cast a spell', () => {
  it('sums the discarded cards and reads a single discarded card', () => {
    const ctx = {
      controllerId,
      xValue: 2,
      lastDiscardedCards: [
        { id: 'island', name: 'Island', manaValue: 0 },
        { id: 'bears', name: 'Grizzly Bears', cmc: 2 },
      ],
    };
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      controllerId,
      { kind: 'reference_amount', raw: 'the total mana value of the discarded cards' },
      ctx as any,
    )).toBe(2);
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      controllerId,
      { kind: 'object_stat', subject: 'the_discarded_card', stat: 'mana_value' },
      { controllerId, lastDiscardedCards: [{ id: 'bolt', name: 'Lightning Bolt', manaValue: 1 }] } as any,
    )).toBe(1);
  });

  it('sums other spells cast this turn and skips the spell that is resolving', () => {
    const state = {
      players: [],
      battlefield: [],
      spellsCastThisTurn: [
        { id: 'tempest', stackId: 'stack-tempest', casterId: controllerId, manaValue: 7 },
        { id: 'bears', stackId: 'stack-bears', casterId: controllerId, card: { cmc: 2 } },
        { id: 'bolt', casterId: controllerId, manaValue: 1 },
        { id: 'theirs', casterId: 'p2', manaValue: 4 },
      ],
    };
    expect(resolveOracleQuantity(
      state as any,
      controllerId,
      { kind: 'reference_amount', raw: "the total mana value of other spells you've cast this turn" },
      { controllerId, sourceId: 'stack-tempest' } as any,
    )).toBe(3);
  });

  it('reads the exiled card power', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      controllerId,
      { kind: 'reference_amount', raw: "the exiled card's power" },
      { controllerId, lastExiledCards: [{ id: 'bears', name: 'Grizzly Bears', power: 2 }] } as any,
    )).toBe(2);
  });

  it('is zero when X was announced as zero and nothing was discarded', () => {
    expect(resolveOracleQuantity(
      { players: [], battlefield: [] } as any,
      controllerId,
      { kind: 'reference_amount', raw: 'the total mana value of the discarded cards' },
      { controllerId, xValue: 0 } as any,
    )).toBe(0);
  });
});
