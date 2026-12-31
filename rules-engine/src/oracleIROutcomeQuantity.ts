// Origin: oracleIRExecutorMainLoop. Shared outcome amounts and cast-to-entry
// dispatch for draw, life, damage, tokens and counters. Entries: appliedOutcome, prepareOutcomeStep.
import { prepareLinkedFollowupStep } from './oracleIRLinkedFollowupSteps';
import type { GameState } from '../../shared/src';
import { parseNumberWord } from '../../shared/src/textUtils';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import type { OracleEffectStepThisWayBinding } from './oracleIRThisWayBinding';
import { bindThatManyToPriorStepSubjects } from './oracleIRThatManyPriorStepBinding';
import { committedProducerIndex, outcomeProducer, resolveScalarOutcome, resolveThisWayTrait, type ScalarReference } from './oracleIRThisWayResolver';
import type { OracleIRScalarOutcome, ThisWayReference } from './oracleIRTransitionTypes';

type Consumer = Extract<OracleEffectStep, {
  kind: 'gain_life' | 'lose_life' | 'draw' | 'deal_damage' | 'create_token' | 'add_counter';
}> & OracleEffectStepThisWayBinding;

/** Called after a successful commit, never for a pending or skipped step.
 * Damage includes infect and marked damage, so a life diff is not its measure.
 * Life mutations already carry signed, post-replacement deltas.
 */
export function appliedOutcome(
  ctx: OracleIRExecutionContext, step: OracleEffectStep,
  result: { count?: number; replayMutations?: readonly OracleIRReplayMutation[] },
) {
  const count = typeof result.count === 'number' && Number.isFinite(result.count) ? result.count : undefined;
  const kind = step.kind;
  if (count === undefined || (kind !== 'deal_damage' && kind !== 'gain_life' && kind !== 'lose_life')) {
    return { count, ctx };
  }
  let outcome: OracleIRScalarOutcome = { kind, total: Math.max(0, count) };
  if (kind !== 'deal_damage') {
    const byPlayer: Record<string, number> = {};
    let total = 0;
    for (const mutation of result.replayMutations ?? []) {
      if (mutation.kind !== 'adjustLife') continue;
      const amount = Math.max(0, kind === 'gain_life' ? mutation.delta : -mutation.delta);
      byPlayer[mutation.playerId] = (byPlayer[mutation.playerId] ?? 0) + amount;
      total += amount;
    }
    outcome = { kind, total, byPlayer };
  }
  const scalarOutcomes = { ...ctx.scalarOutcomes, [ctx.currentStepIndex ?? 0]: outcome };
  return { count: outcome.total, ctx: { ...ctx, scalarOutcomes } };
}

function scalarReference(step: Consumer, ctx: OracleIRExecutionContext): ScalarReference | undefined {
  const amount = step.amount;
  if (amount?.kind !== 'reference_amount' && amount?.kind !== 'x') return;
  const text = amount.kind === 'reference_amount'
    ? amount.raw
    : ('whereX' in step && step.whereX?.raw ? step.whereX.raw : step.raw);
  const clause = String(text ?? '').toLowerCase().trim().replace(/^x is /, '').replace(/[.]$/, '');
  const equalToThisWay = clause.match(/\bequal to ((?:twice )?(?:the )?(?:amount of )?(?:damage dealt|life (?:you )?(?:lost|gained)) this way)$/);
  const match = /^(twice )?(?:the )?(?:amount of )?(damage dealt|life (you )?(lost|gained)) this way$/.exec(
    equalToThisWay ? String(equalToThisWay[1] || '') : clause,
  );
  if (!match) return;
  const kind = match[4] === 'lost' ? 'lose_life' : match[4] === 'gained' ? 'gain_life' : 'deal_damage';
  const index = committedProducerIndex(ctx, kind, step.thisWayAntecedentStepIndex);
  if (index === null) return; // Standalone trigger/event amount, not a step reference.
  return {
    scalarKind: kind, antecedentStepIndex: index, multiplier: match[1] ? 2 : 1,
    ...(match[3] ? { playerId: ctx.controllerId } : {}),
  };
}

function objectReference(step: Consumer, ctx: OracleIRExecutionContext): ThisWayReference | undefined {
  const raw = String(step.raw ?? '').toLowerCase().trim();
  const amount = step.amount;
  const quantity = amount?.kind === 'reference_amount' ? String(amount.raw ?? '').toLowerCase() : '';
  const text = quantity.includes('this way') ? quantity : raw;
  if (!text.includes('this way') || /\b(?:half|rounded|plus|minus)\b/.test(text)) return;
  const match = /\b(for each|(?:the )?number of|(?:the )?(total|greatest|least) (power|toughness|mana value) (?:of|among)) (?:all |the )?(creature|permanent|artifact|land|enchantment|planeswalker|battle|nonland|noncreature|card)s?(?: cards?)? (?:that )?(you )?(sacrificed|destroyed|milled|put into a graveyard) this way\b/.exec(text);
  if (!match) return;
  const graveyard = match[6] === 'put into a graveyard';
  if (graveyard && step.thisWayAntecedentStepKind !== 'mill') return;
  const outputRole = match[6] === 'destroyed' ? 'destroyed' : match[6] === 'sacrificed' ? 'sacrificed' : 'milled';
  const index = committedProducerIndex(ctx, outcomeProducer[outputRole], step.thisWayAntecedentStepIndex);
  if (index === null) return;
  // These are iterations over individual objects, not one lump sum per recipient.
  if (step.kind === 'create_token' && (step.who?.kind === 'controller_of_referenced_object'
    || step.who?.kind === 'owner_of_referenced_object' || /\bcopy of\b/.test(raw))) return;
  let multiplier = 1;
  if (match[1] === 'for each') {
    // Prefer the words in the clause: the parser may have kept just the
    // counted expression or parsed a plain token amount before the suffix.
    const word = raw.match(/\b(?:draws?|gains?|loses?|deals?|creates?|enters? (?:the battlefield )?with|puts?) ([a-z]+|\d+)\b/)?.[1]
      ?? quantity.match(/^([a-z]+|\d+) /)?.[1];
    const factor = parseNumberWord(word ?? '') ?? (amount?.kind === 'number' ? amount.value : null);
    if (factor === null) return;
    multiplier = factor;
  } else if (/\btwice (?:the )?(?:number|total|greatest|least)\b/.test(text)) {
    multiplier = 2;
  }
  const stat = match[3];
  const type = match[4];
  const typeLineMatch = type.startsWith('non') ? { excludes: [type.slice(3)] } : { includes: [type] };
  return {
    binding: 'this_way', outputRole, antecedentStepIndex: index, multiplier,
    aggregation: match[2] === 'greatest' || match[2] === 'least' ? match[2] : stat ? 'total' : 'count',
    trait: stat === 'mana value' ? 'manaValue' : stat === 'toughness' ? 'toughness' : stat ? 'power' : 'object',
    subjectFilter: {
      ...(type === 'permanent' || type === 'card' ? {} : { typeLineMatch }),
      ...(graveyard ? { committedDestination: 'graveyard' as const } : {}),
      ...(match[5] && outputRole === 'milled' ? { ownerId: ctx.controllerId } : {}),
      ...(match[5] && outputRole === 'sacrificed' ? { controllerId: ctx.controllerId } : {}),
    },
  };
}

function castEntryResult(state: GameState, stackItemId: string, counter: string, amount: number) {
  const spell = state.stack?.find(item => item.id === stackItemId && item.type === 'spell');
  // The ability resolves independently even when the spell was countered.
  if (!spell || !amount) return { applied: true, state, log: [] };
  const previous = (spell as { entersBattlefieldWithCounters?: Record<string, number> }).entersBattlefieldWithCounters
    ?? (spell.card as { entersBattlefieldWithCounters?: Record<string, number> } | undefined)?.entersBattlefieldWithCounters;
  const counters = { ...previous, [counter]: (previous?.[counter] ?? 0) + amount };
  const stack = state.stack.map(item => item === spell ? { ...item, entersBattlefieldWithCounters: counters } : item);
  const mutation: OracleIRReplayMutation = { kind: 'setStackEntryCounters', stackItemId, counters };
  return { applied: true, state: { ...state, stack }, log: [], replayMutations: [mutation] };
}

/** Undefined means this step has already been accounted for by the loop. */
export function prepareOutcomeStep(loop: MainLoopStepFamilyCtx, step: OracleEffectStep): OracleEffectStep | undefined {
  // A continuation may retry an index. Discard the previous result before
  // dispatch, including when the new producer is skipped or deferred.
  if (loop.currentCtx.scalarOutcomes?.[loop.stepIndex]) {
    const scalarOutcomes = { ...loop.currentCtx.scalarOutcomes };
    delete scalarOutcomes[loop.stepIndex];
    loop.currentCtx = { ...loop.currentCtx, scalarOutcomes };
  }
  // "..., then create/add/draw that many": the count of objects the previous zone-moving step committed.
  const linked = prepareLinkedFollowupStep(loop, step);
  if (!linked) return;
  step = bindThatManyToPriorStepSubjects(loop, linked) ?? linked;
  if (step.kind === 'sacrifice' || step.kind === 'destroy' || step.kind === 'mill') {
    // A resumed or failed producer cannot inherit the record of an earlier
    // resolution that used the same absolute index. Keep earlier steps intact.
    loop.stepLedger.delete(loop.stepIndex);
    loop.appliedStepKinds.delete(loop.stepIndex);
    return step;
  }
  if (step.kind !== 'gain_life' && step.kind !== 'lose_life' && step.kind !== 'draw'
    && step.kind !== 'deal_damage' && step.kind !== 'create_token' && step.kind !== 'add_counter') return step;
  const ctx = loop.currentCtx;
  const ref = scalarReference(step, ctx) ?? objectReference(step, ctx);
  if (!ref) return step;
  const resolved = 'scalarKind' in ref ? resolveScalarOutcome(ref, ctx) : resolveThisWayTrait(ref, ctx);
  if (resolved === null) {
    loop.recordSkippedStep(step, `Missing committed outcome: ${step.raw}`, 'unknown_amount');
    return;
  }
  const value = Math.max(0, resolved);
  if (step.kind === 'add_counter' && /^this \w+ enters (?:the battlefield )?with\b/i.test(step.raw)) {
    const id = ctx.resolutionInputs?.castStackItemId;
    if (!id) {
      loop.recordSkippedStep(step, `Missing originating cast: ${step.raw}`, 'no_deterministic_target');
      return;
    }
    loop.applyHandledStepResult(step, castEntryResult(loop.nextState, id, step.counter, value));
    return;
  }
  const prepared: Consumer & { outcomeReference: ThisWayReference | ScalarReference } = {
    ...step, amount: { kind: 'number', value }, outcomeReference: ref,
  };
  return prepared;
}
