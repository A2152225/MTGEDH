import { describe, expect, it } from 'vitest';
import { buildOracleIRExecutionContext } from '../src/oracleIRExecutor';
import { collectLedgerCardsAtAntecedent, resolveTotalPowerFromLedgerAntecedent } from '../src/oracleIRLedgerCardAccess';
import {
  answerObjectChoice,
  bindResolutionObjects,
  createResolutionInputs,
  readResolutionInput,
  readStepSubjects,
  requestObjectChoice,
} from '../src/oracleIRResolutionSlots';
import { snapshotObjectAtZone } from '../src/oracleIRSnapshotFactory';
import { createEmptyStepLedger } from '../src/oracleIRStepLedger';
import { deserializeStepLedgerFromEvent, serializeStepLedgerForEvent } from '../src/oracleIRStepLedgerRuntime';
import { resolveSnapshotCountAtAntecedent, resolveThisWayTrait } from '../src/oracleIRThisWayResolver';

const target = { kind: 'target', stepIndex: 3, group: 'main' } as const;
const choice = { kind: 'choice', stepIndex: 3, group: 'main', playerId: 'p1' } as const;

describe('resolution input slots', () => {
  it('keeps groups, costs, steps, players and copies distinct and preserves ordered IDs', () => {
    const ids = ['B', 'A'];
    const bound = bindResolutionObjects(createResolutionInputs('stack:1'), target, ids);
    ids.reverse();
    const cost = { ...target, kind: 'cost' } as const;
    const paid = bindResolutionObjects(bound, cost, ['C']);
    const extra = bindResolutionObjects(paid, { ...target, group: 'other' }, ['A']);
    const pending = requestObjectChoice(extra, choice, ['A', 'D'], 0, 1);
    expect(readResolutionInput(pending, target)?.ids).toEqual(['B', 'A']);
    expect(readResolutionInput(pending, cost)?.ids).toEqual(['C']);
    expect(readResolutionInput(pending, { ...target, group: 'other' })?.ids).toEqual(['A']);
    expect(readResolutionInput(pending, { ...target, stepIndex: 4 })).toBeUndefined();
    expect(readResolutionInput(pending, { ...choice, playerId: 'p2' })).toBeUndefined();
    expect(readResolutionInput(bound, choice)).toBeUndefined();
    expect(readResolutionInput(createResolutionInputs('copy'), target)).toBeUndefined();
    expect(() => bindResolutionObjects(pending, target, ['D'])).toThrow(/already bound/);
  });

  it('round-trips a pending and empty answer independently and leaves an undo point intact', () => {
    const pending = requestObjectChoice(createResolutionInputs('r'), choice, ['A'], 0, 1);
    const answered = answerObjectChoice(JSON.parse(JSON.stringify(pending)), 'r', choice, []);
    const restored = JSON.parse(JSON.stringify(answered));
    expect(readResolutionInput(restored, choice)).toMatchObject({ status: 'answered', ids: [] });
    expect(readResolutionInput(pending, choice)?.status).toBe('pending');
    expect(answerObjectChoice(restored, 'r', choice, [])).toBe(restored);
    expect(() => answerObjectChoice(restored, 'r', choice, ['A'])).toThrow(/already answered/);
    expect(answerObjectChoice(pending, 'r', choice, ['A'])).not.toEqual(answered);
  });

  it('rejects stale, cross-player, duplicate, out-of-range and ineligible answers', () => {
    const pending = requestObjectChoice(createResolutionInputs('r'), choice, ['A', 'B', 'C'], 2, 2);
    expect(() => answerObjectChoice(pending, 'copy', choice, ['A', 'B'])).toThrow(/Stale/);
    expect(() => answerObjectChoice(pending, 'r', { ...choice, playerId: 'p2' }, ['A', 'B'])).toThrow(/No choice/);
    for (const ids of [['A'], ['A', 'A'], ['A', 'D'], ['A', 'B', 'C']]) {
      expect(() => answerObjectChoice(pending, 'r', choice, ids)).toThrow();
    }
    expect(() => requestObjectChoice(pending, choice, [], 0, 0)).toThrow(/already requested/);
    expect(() => requestObjectChoice(pending, { ...choice, group: 'x' }, [], 1, 1)).toThrow(/bounds/);
    expect(readResolutionInput(pending, choice)?.status).toBe('pending');
  });
});

describe('resolution step subjects', () => {
  it('reads only recorded objects, not announced targets, with owner and controller at snapshot time', () => {
    const inputs = bindResolutionObjects(createResolutionInputs('r'), target, ['A', 'B', 'C']);
    const stepLedger = createEmptyStepLedger();
    const snap = (id: string, ownerId: string, controllerId: string, power: number) => snapshotObjectAtZone({
      object: { id, owner: ownerId, controller: controllerId, power, toughness: 3,
        card: { id: `card-${id}`, name: id, type_line: 'Creature — Test', power, toughness: 3 } },
      zone: 'battlefield', ownerId, controllerId, affectedByStepIndex: 3,
      transitionId: `move-${id}`, transitionKind: 'zone-change',
    });
    // B was selected but did not move. C was controlled by someone other than its owner.
    stepLedger.set(3, [snap('A', 'p1', 'p1', 2), snap('C', 'p1', 'p2', 5)]);
    stepLedger.set(4, []);
    const saved = JSON.parse(JSON.stringify({ inputs, ledger: serializeStepLedgerForEvent(stepLedger) }));
    const ctx = buildOracleIRExecutionContext({
      controllerId: 'p1', currentStepIndex: 5, stepLedger: deserializeStepLedgerFromEvent(saved.ledger),
    });
    expect(readResolutionInput(saved.inputs, target)?.ids).toEqual(['A', 'B', 'C']);
    expect(readStepSubjects(ctx, 2)).toBeUndefined();
    expect(readStepSubjects(ctx, 4)).toEqual([]);
    expect(readStepSubjects(ctx, 3, { zone: 'hand' })).toEqual([]);
    expect(resolveSnapshotCountAtAntecedent(ctx, 3, { ownerId: 'p1', typeIncludes: 'creature' })).toBe(2);
    expect(resolveTotalPowerFromLedgerAntecedent(ctx, 3, { ownerId: 'p1' })).toBe(7);
    expect(collectLedgerCardsAtAntecedent(ctx, 3, { controllerId: 'p2' }).map(card => card.id)).toEqual(['C']);
    expect(resolveThisWayTrait({
      binding: 'this_way', antecedentStepIndex: 3, trait: 'power', aggregation: 'total',
      subjectFilter: { controllerId: 'p2', zone: 'battlefield', typeLineMatch: { excludes: ['land'] } },
    }, ctx)).toBe(5);
  });
});
