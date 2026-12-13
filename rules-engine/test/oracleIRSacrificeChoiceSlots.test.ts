import { describe, expect, it } from 'vitest';
import { parseOracleTextToIR } from '../src/oracleIRParser';
import { applyOracleIRStepsToGameState } from '../src/oracleIRExecutor';
import { answerObjectChoice, createResolutionInputs, readResolutionInput } from '../src/oracleIRResolutionSlots';
import { planSacrificeChoices } from '../src/oracleIRSacrificeChoiceSlots';
import { asGameState } from './helpers/gameStateFixture';

function sacrifice(text: string) {
  const step = parseOracleTextToIR(text, 'Test').abilities.flatMap(a => a.steps ?? [])
    .find(s => s.kind === 'sacrifice');
  if (!step || step.kind !== 'sacrifice') throw new Error(`No sacrifice step: ${text}`);
  return step;
}

const ctx = { controllerId: 'p1' };
const step = sacrifice('Each player sacrifices two creatures of their choice.');
const board = () => asGameState({
  players: ['p1', 'p2', 'p3', 'p4'].map(id => ({ id })),
  turnOrder: ['p1', 'p2', 'p3', 'p4'],
  turnPlayer: 'p2',
  activePlayerIndex: 1,
  battlefield: [
    ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => ({
      id, controller: i < 3 ? 'p1' : i < 6 ? 'p2' : 'p3', card: { name: id, type_line: 'Creature' },
    })),
    { id: 'land', controller: 'p1', card: { name: 'Land', type_line: 'Land' } },
    { id: 'out', controller: 'p4', phasedOut: true, card: { name: 'Gone', type_line: 'Creature' } },
  ],
});

describe('counted sacrifice planning (no game mutation)', () => {
  it('collects separate answers in active-player order, including forced and zero selections', () => {
    const state = board();
    const before = JSON.stringify(state);
    const first = planSacrificeChoices(state, step, ctx, createResolutionInputs('r'), 4);
    if (first?.status !== 'pending') throw new Error('Expected initial choice');
    expect(first.next.playerId).toBe('p2');
    expect(readResolutionInput(first.inputs, first.next)).toMatchObject({
      eligibleIds: ['d', 'e', 'f'], min: 2, max: 2, status: 'pending',
    });
    expect(readResolutionInput(first.inputs, { ...first.next, playerId: 'p3' })).toMatchObject({
      status: 'answered', ids: ['g'],
    });
    expect(readResolutionInput(first.inputs, { ...first.next, playerId: 'p4' })).toMatchObject({
      status: 'answered', ids: [],
    });
    expect(() => answerObjectChoice(first.inputs, 'r', first.next, ['a', 'd'])).toThrow(/Invalid/);
    const answered = answerObjectChoice(first.inputs, 'r', first.next, ['f', 'd']);
    const second = planSacrificeChoices(state, step, ctx, JSON.parse(JSON.stringify(answered)), 4);
    if (second?.status !== 'pending') throw new Error('Expected second choice');
    expect(second.next.playerId).toBe('p1');
    expect(readResolutionInput(second.inputs, second.next)?.eligibleIds).toEqual(['a', 'b', 'c']);
    const complete = answerObjectChoice(second.inputs, 'r', second.next, ['a', 'c']);
    expect(planSacrificeChoices(state, step, ctx, complete, 4)).toMatchObject({
      status: 'ready', selectedIds: ['f', 'd', 'g', 'a', 'c'],
    });
    expect(JSON.stringify(state)).toBe(before);
    expect(planSacrificeChoices(state, step, ctx, first.inputs, 4)).toEqual(first);
  });

  it('resumes only the answered absolute step and counts actual sacrifices, including zero', () => {
    const state = board();
    const context = {
      ...ctx, currentStepIndex: 4, interactivePlayerChoices: true,
      selectorContext: { chosenObjectIds: ['a', 'b', 'd', 'e'] },
    };
    const options = { haltOnPlayerChoiceRequired: true };
    const first = planSacrificeChoices(state, step, context, createResolutionInputs('r'), 4);
    if (first?.status !== 'pending') throw new Error('Expected initial choice');
    const partial = answerObjectChoice(first.inputs, 'r', first.next, ['d', 'f']);
    const second = planSacrificeChoices(state, step, context, partial, 4);
    if (second?.status !== 'pending') throw new Error('Expected second choice');
    const resolutionInputs = answerObjectChoice(second.inputs, 'r', second.next, ['a', 'c']);
    const result = applyOracleIRStepsToGameState(state, [step, step], { ...context, resolutionInputs }, options);
    // The second sacrifice is forced: only b and e remain, despite both
    // players having answered a different choice at absolute index 4.
    expect(result.appliedSteps).toHaveLength(2);
    expect(result.lastReferenceAmount).toBe(2);
    expect(result.state.battlefield.map(p => p.id)).toEqual(['land', 'out']);
    expect(result.replayMutations).toHaveLength(7);
    const zero = applyOracleIRStepsToGameState(result.state, [step], context, options);
    expect(zero.lastStepOutcome).toMatchObject({ kind: 'applied', count: 0 });
    expect(zero.lastReferenceAmount).toBe(0);
    const pending = applyOracleIRStepsToGameState(state, [step], { ...context, resolutionInputs: partial }, options);
    expect(pending.appliedSteps).toHaveLength(0);
    expect(pending.state.battlefield).toEqual(state.battlefield);
    expect(pending.automationGaps[0].metadata?.sacrificeChoiceIndex).toBe(4);
  });

  it('refuses to substitute a new object when a selection is stale', () => {
    const state = board();
    const first = planSacrificeChoices(state, step, ctx, createResolutionInputs('r'), 0);
    if (first?.status !== 'pending') throw new Error('Expected initial choice');
    const inputs = answerObjectChoice(first.inputs, 'r', first.next, ['d', 'e']);
    const changed = asGameState({
      ...state, battlefield: state.battlefield.map(p => p.id === 'd' ? { ...p, id: 'returned' } : p),
    });
    expect(planSacrificeChoices(changed, step, ctx, inputs, 0)).toEqual({ status: 'stale', playerId: 'p2' });
  });

  it('respects sacrifice protection and excludes the source controller for each opponent', () => {
    const state = board();
    const shield = { id: 'shield', controller: 'p2', card: {
      name: 'Test', type_line: 'Creature',
      oracle_text: "Spells and abilities your opponents control can't cause you to sacrifice permanents.",
    } };
    const protectedBoard = asGameState({ ...state, battlefield: [...state.battlefield, shield] });
    const opponentStep = sacrifice('Each opponent sacrifices three creatures of their choice.');
    expect(planSacrificeChoices(protectedBoard, opponentStep, ctx, createResolutionInputs('r'), 0))
      .toMatchObject({ status: 'ready', selectedIds: ['g'] });
  });

  it('does not infer an answer for an optional or unrelated selection', () => {
    const inputs = createResolutionInputs('r');
    expect(planSacrificeChoices(board(), { ...step, optional: true }, ctx, inputs, 0)).toBeNull();
    expect(planSacrificeChoices(board(), {
      ...step, what: { kind: 'raw', text: 'two attacking creatures of their choice' },
    }, ctx, inputs, 0)).toBeNull();
  });
});
