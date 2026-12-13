import { describe, expect, it } from 'vitest';
import type { OracleEffectStep } from '../src/oracleIR';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { createEmptyStepLedger } from '../src/oracleIRStepLedger';
import { deserializeStepLedgerFromEvent, serializeStepLedgerForEvent } from '../src/oracleIRStepLedgerRuntime';
import { resolveThisWayTrait } from '../src/oracleIRThisWayResolver';
import { asGameState } from './helpers/gameStateFixture';

const board = () => asGameState({
  players: [
    { id: 'p1', life: 20, hand: [], library: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
    { id: 'p2', life: 20 },
  ],
  battlefield: ['p1', 'p2'].map((controller, i) => ({
    id: `perm-${i}`, controller, owner: 'p2', isToken: i === 1,
    card: { id: `card-${i}`, name: `Test ${i}`, type_line: 'Creature', power: String(i + 2), toughness: '1' },
  })),
});
const ctx = { controllerId: 'p1', interactivePlayerChoices: true };
const who = { kind: 'you' } as const;
const sacrifice: OracleEffectStep = {
  kind: 'sacrifice', who: { kind: 'each_player' }, what: { kind: 'raw', text: 'a creature' },
  raw: 'Each player sacrifices a creature',
};
const bound = {
  thisWayAntecedentStepIndex: 0, thisWayAntecedentStepKind: 'sacrifice',
  amount: { kind: 'reference_amount', raw: 'two for each creature sacrificed this way' },
} as const;

describe('committed outcome quantities', () => {
  it('reads a specific producer across an unrelated amount and a later empty sacrifice', () => {
    const steps: OracleEffectStep[] = [
      sacrifice,
      { kind: 'gain_life', who, amount: { kind: 'number', value: 7 }, raw: 'You gain 7 life' },
      sacrifice,
      { ...bound, kind: 'gain_life', who, raw: 'You gain 2 life for each creature sacrificed this way' },
      { ...bound, kind: 'create_token', who, token: 'Treasure', raw: 'Create two Treasure tokens for each creature sacrificed this way' },
      { ...bound, kind: 'draw', who, amount: { kind: 'reference_amount', raw: 'a card for each permanent sacrificed this way' },
        raw: 'Draw a card for each permanent sacrificed this way' },
      { ...bound, kind: 'deal_damage', target: { kind: 'raw', text: 'each opponent' },
        raw: 'This spell deals 2 damage to each opponent for each creature sacrificed this way' },
    ];
    const result = applyOracleIRStepsToGameState(board(), steps, ctx);
    expect(result.skippedSteps).toEqual([]);
    expect(result.state.players.map(p => p.life)).toEqual([31, 16]);
    expect(result.state.battlefield).toHaveLength(4);
    expect(result.replayMutations).toContainEqual(expect.objectContaining({ kind: 'drawCards', count: 2 }));
  });

  it('preserves controller, owner and traits through serialization and distinguishes missing from zero', () => {
    const ledger = createEmptyStepLedger();
    applyOracleIRStepsToGameState(board(), [sacrifice, sacrifice], { ...ctx, stepLedger: ledger });
    const saved = JSON.parse(JSON.stringify(serializeStepLedgerForEvent(ledger)));
    const context = { ...ctx, stepLedger: deserializeStepLedgerFromEvent(saved),
      appliedStepKinds: new Map([[0, 'sacrifice'], [1, 'sacrifice'], [2, 'sacrifice']]), currentStepIndex: 3 };
    const ref = { binding: 'this_way', outputRole: 'sacrificed', antecedentStepIndex: 0,
      trait: 'power', aggregation: 'total', multiplier: 2 } as const;
    expect(resolveThisWayTrait(ref, context)).toBe(10);
    expect(resolveThisWayTrait({ ...ref, subjectFilter: { controllerId: 'p1' } }, context)).toBe(4);
    expect(resolveThisWayTrait({ ...ref, subjectFilter: { ownerId: 'p1' } }, context)).toBe(0);
    expect(resolveThisWayTrait({ ...ref, antecedentStepIndex: 1 }, context)).toBe(0);
    expect(resolveThisWayTrait({ ...ref, antecedentStepIndex: 2 }, context)).toBeNull();
    expect(resolveThisWayTrait(ref, { ...context, appliedStepKinds: new Map([[0, 'scry']]) })).toBeNull();
  });

  it('does not substitute paid objects or a stale reference amount for a missing bound result', () => {
    const result = applyOracleIRStepsToGameState(board(), [
      { ...bound, kind: 'gain_life', who, raw: 'You gain 2 life for each creature sacrificed this way' },
    ], { ...ctx, currentStepIndex: 1, referenceAmount: 9, lastSacrificedPermanents: [
      { id: 'paid', name: 'Paid', typeLine: 'creature', power: 7, toughness: 3, manaValue: 4, colors: [] },
    ] });
    expect(result.skippedSteps).toHaveLength(1);
    expect(result.state.players[0].life).toBe(20);
  });

  it('excludes an uncommitted member of a simultaneous batch and uses live pre-move power', () => {
    const ledger = createEmptyStepLedger();
    const result = applyOracleIRStepsToGameState(board(), [
      sacrifice,
      { ...bound, kind: 'gain_life', who, raw: 'You gain 2 life for each creature sacrificed this way' },
    ], {
      ...ctx, stepLedger: ledger, transitionHaltState: { halted: false, deferred: [] },
      resolveCurrentPowerToughness: state => ({ power: state.battlefield.length + 3, toughness: 1 }),
      serverBridge: {
        proposeTransitions(transitions) {
          if (transitions[0]?.stepKind !== 'sacrifice') return { halt: false, ready: transitions };
          const [ready, deferred] = transitions;
          return { halt: true, ready: [ready], deferred: [{
            ...deferred, event: { ...deferred.event, metadata: { replacementChoice: { effectId: 'commander-zone-replacement-choice' } } },
          }] };
        },
      },
    });
    expect(result.state.battlefield).toHaveLength(1);
    expect(ledger.get(0)).toEqual([expect.objectContaining({ outputRole: 'sacrificed', power: 5 })]);
    expect(result.state.players[0].life).toBe(22);
  });

  it('does not reuse a previous resolution when the new producer fails at the same index', () => {
    const stepLedger = createEmptyStepLedger();
    applyOracleIRStepsToGameState(board(), [sacrifice], { ...ctx, stepLedger });
    const result = applyOracleIRStepsToGameState(board(), [
      { ...sacrifice, what: { kind: 'raw', text: 'an unsupported object' }, raw: 'Sacrifice an unsupported object' },
      { ...bound, kind: 'gain_life', who, raw: 'You gain 2 life for each creature sacrificed this way' },
    ], { ...ctx, stepLedger, appliedStepKinds: new Map([[0, 'sacrifice']]) });
    expect(result.skippedSteps.map(s => s.kind)).toEqual(['sacrifice', 'gain_life']);
    expect(result.state.players[0].life).toBe(20);
  });

  it('executes a parsed total against the pre-move characteristics', () => {
    const steps = parseOracleTextToIR('Each player sacrifices a creature. You gain life equal to the total power of creatures sacrificed this way.', 'Test')
      .abilities.flatMap(a => a.steps ?? []);
    expect(steps.map(s => s.kind)).toEqual(['sacrifice', 'gain_life']);
    const result = applyOracleIRStepsToGameState(board(), steps, ctx);
    expect(result.state.players[0].life).toBe(25);
  });
});
