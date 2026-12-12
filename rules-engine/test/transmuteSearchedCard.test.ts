import { describe, expect, it } from 'vitest';
import type { PlayerID } from '../../shared/src';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { evaluateExtendedConditionalClause } from '../src/oracleIRExecutorConditionalStepSupportExtended';
import { tryApplyMoveZoneEarlyGuardSteps } from '../src/oracleIRExecutorMoveZoneEarlyGuardSteps';

const controllerId = 'p1' as PlayerID;

describe('search for a type card, then put it', () => {
  it('parses a bare type search instead of a leftover static', () => {
    const ir = parseOracleTextToIR(
      "Sacrifice an artifact. If you do, search your library for an artifact card. If that card's mana value is less than or equal to the sacrificed artifact's mana value, put it onto the battlefield. Then shuffle.",
      'Transmute Artifact',
    );
    const steps = ir.abilities.flatMap((ability: any) => ability.steps);
    const searchParent = steps.find((step: any) => step.kind === 'conditional' && /search your library/i.test(String(step.raw || '')));
    const search = (searchParent as any)?.steps?.[0];
    expect(search).toMatchObject({
      kind: 'search_library',
      destination: 'hand',
      shuffle: false,
      criteria: { kind: 'raw', text: 'artifact' },
    });
  });

  it('compares the found artifact with the sacrificed artifact, and is false when nothing was found', () => {
    const normalizedRaw = "that card's mana value is less than or equal to the sacrificed artifact's mana value";
    const base = {
      raw: '',
      normalizedRaw,
      controllerId,
      lastActionOutcome: null,
      lastDiscardedCards: [],
      nextState: { players: [] } as any,
    };
    expect(evaluateExtendedConditionalClause({
      ...base,
      lastMovedCards: [],
      ctx: { controllerId, lastSacrificedPermanents: [{ manaValue: 2 }] },
    })).toBe(false);
    expect(evaluateExtendedConditionalClause({
      ...base,
      lastMovedCards: [{ id: 'mem', cmc: 0 }],
      ctx: { controllerId, lastSacrificedPermanents: [{ manaValue: 2 }] },
    })).toBe(true);
    expect(evaluateExtendedConditionalClause({
      ...base,
      lastMovedCards: [{ id: 'colossus', card: { cmc: 6 } }],
      ctx: { controllerId, lastSacrificedPermanents: [{ manaValue: 2 }] },
    })).toBe(false);
  });

  it('puts the searched card from hand onto the battlefield, and does nothing when the search missed', () => {
    const missed = tryApplyMoveZoneEarlyGuardSteps(
      { players: [{ id: controllerId, hand: [], library: [], graveyard: [], exile: [] }], battlefield: [] } as any,
      { kind: 'move_zone', to: 'battlefield', raw: 'put it onto the battlefield' } as any,
      { controllerId },
    );
    expect(missed?.applied).toBe(true);
    expect((missed as any)?.state?.battlefield || []).toEqual([]);

    const state = {
      players: [{
        id: controllerId,
        hand: [{ id: 'mem', name: 'Memnite', type_line: 'Artifact Creature — Myr' }],
        library: [],
        graveyard: [],
        exile: [],
      }],
      battlefield: [],
    };
    const put = tryApplyMoveZoneEarlyGuardSteps(
      state as any,
      { kind: 'move_zone', to: 'battlefield', raw: 'Put that card onto the battlefield' } as any,
      { controllerId, lastMovedCards: [{ id: 'mem', name: 'Memnite' }] } as any,
    );
    expect(put?.applied).toBe(true);
    expect((put as any).state.players[0].hand).toEqual([]);
    expect((put as any).state.battlefield.map((perm: any) => perm.card?.name || perm.name)).toEqual(['Memnite']);
  });
});
