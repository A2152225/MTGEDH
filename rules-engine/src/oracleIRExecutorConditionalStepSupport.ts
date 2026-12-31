import { evaluateBattlefieldCountCondition } from './oracleIRConditionalBattlefieldCount';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { OracleEffectStepThisWayBinding } from './oracleIRThisWayBinding';
import { evaluateCommittedPredicate } from './oracleIRThisWayResolver';
import { getContextSourceObject } from './oracleIRExecutorContextRefUtils';
import { getAmountOfManaSpent } from './oracleIRExecutorManaUtils';
import { getSourceCounterCount } from './oracleIRExecutorConditionalStepSupportHelpers.js';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown.js';
import { getProcessedBattlefield } from './oracleIRExecutorCreatureStepUtils';
import { findObjectByIdInState } from './oracleIRExecutorModifyPtWhereUtils';
import { evaluateExtendedConditionalClause } from './oracleIRExecutorConditionalStepSupportExtended';
import {
  type ConditionalCondition,
  type EvaluateConditionalWrapperConditionParams,
  resolveUnlessPayInnerCondition,
} from './oracleIRExecutorConditionalStepSupportHelpers.js';
import { tryEvaluateConditionalUnlessPayYouDoOtherwise } from './oracleIRExecutorConditionalStepUnlessPay.js';
import { tryEvaluateConditionalCreaturesDiedThisTurn } from './oracleIRExecutorConditionalStepCreaturesDied.js';
import { tryEvaluateConditionalKicked } from './oracleIRExecutorConditionalStepKicked.js';
import { tryEvaluateConditionalSpellCastFlagOrKeyword } from './oracleIRExecutorConditionalStepSpellCastFlagOrKeyword.js';
import { tryEvaluateConditionalYouHaveGraveyard } from './oracleIRExecutorConditionalStepYouHaveGraveyard.js';
import { tryEvaluateConditionalItsStatComparison } from './oracleIRExecutorConditionalStepItsStatComparison.js';
import { tryEvaluateConditionalSourceLastKnown } from './oracleIRExecutorConditionalStepSourceLastKnown.js';
import { tryEvaluateConditionalStillOnTopOfLibrary } from './oracleIRExecutorConditionalStepStillOnTop.js';
import { tryEvaluateWinIfCastSameNameThisGame } from './oracleIRExecutorWinIfCastSameNameThisGame.js';
import { tryEvaluateWinIfControlDifferentNames } from './oracleIRExecutorWinIfControlDifferentNames.js';
import {
  normalizeIfConditionClauseRaw,
  tryEvaluateConditionalCastHistoryClause,
} from './oracleIRExecutorConditionalStepCastHistoryClauses.js';
import { tryEvaluateConditionalReferentPredicateClause } from './oracleIRExecutorConditionalStepReferentPredicateClauses.js';
import { tryEvaluateConditionalWaveClause } from './oracleIRExecutorConditionalStepWaveClauses.js';
import { tryEvaluateSourceCounterThreshold } from './oracleIRExecutorSourceCounterThreshold.js';
import { tryEvaluateDiscardedThisTurnCondition } from './oracleIRExecutorDiscardedThisTurnCondition.js';

export function evaluateOracleStepUnlessCondition(
  unlessCondition: ConditionalCondition,
  state: GameState,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID = ctx.controllerId,
): boolean | null {
  return evaluateConditionalWrapperCondition({
    condition: unlessCondition,
    nextState: state,
    controllerId,
    ctx,
    lastActionOutcome: undefined,
    lastStepOutcome: undefined,
    lastConditionalEvaluation: undefined,
    pendingSteps: [],
    lastMovedCards: [],
    lastDiscardedCards: [],
    lastCreatedTokenIds: [],
    lastExcessDamageDealtThisWay: undefined,
  });
}

export function evaluateConditionalWrapperCondition(
  params: EvaluateConditionalWrapperConditionParams & OracleEffectStepThisWayBinding,
): boolean | null {
  const decided = evaluateConditionalWrapperConditionCore(params);
  if (decided !== null) return decided;
  const { condition, nextState, controllerId, ctx, lastMovedCards, lastDiscardedCards } = params;
  if (condition.kind !== 'if' && condition.kind !== 'as_long_as') return null;
  // Generic grammar runs last: several specific evaluators return null for shapes they only partly cover,
  // so this never replaces an answer one of them decided.
  const normalizedRaw = normalizeIfConditionClauseRaw(condition.raw);
  const castHistory = tryEvaluateConditionalCastHistoryClause({ normalizedRaw, nextState, controllerId, ctx, lastMovedCards });
  if (castHistory !== undefined) return castHistory;
  const referent = tryEvaluateConditionalReferentPredicateClause({
    normalizedRaw, nextState, controllerId, ctx, lastMovedCards, lastDiscardedCards,
  });
  if (referent !== undefined) return referent;
  const wave = tryEvaluateConditionalWaveClause({
    normalizedRaw, nextState, controllerId, ctx, lastActionOutcome: params.lastActionOutcome, lastMovedCards, lastDiscardedCards,
  });
  if (wave !== undefined) return wave;
  return evaluateBattlefieldCountCondition(normalizedRaw, nextState, String(ctx.sourceId || ''), (part) =>
    evaluateConditionalWrapperCondition({ ...params, condition: { ...condition, raw: part } }));
}

function evaluateConditionalWrapperConditionCore(
  params: EvaluateConditionalWrapperConditionParams & OracleEffectStepThisWayBinding,
): boolean | null {
  const {
    condition,
    nextState,
    controllerId,
    ctx,
    lastActionOutcome,
    lastMovedCards,
    lastDiscardedCards,
    lastExcessDamageDealtThisWay,
  } = params;

  if (condition.kind === 'unless') {
    const inner = String(condition.raw || '')
      .replace(/\u2019/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const unlessResolved = resolveUnlessPayInnerCondition(inner, ctx, nextState, controllerId);
    if (unlessResolved !== undefined) return unlessResolved;
    {
      const extended = evaluateExtendedConditionalClause({
        normalizedRaw: inner,
        raw: condition.raw,
        nextState,
        controllerId,
        ctx,
        lastActionOutcome,
        lastMovedCards,
        lastDiscardedCards,
        lastExcessDamageDealtThisWay,
        step: params.step,
      });
      if (extended !== null) return extended;
    }
    return null;
  }

  if (condition.kind !== 'if' && condition.kind !== 'as_long_as') return null;

  const raw = String(condition.raw || '').trim().toLowerCase();
  let normalizedRaw = raw.replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  if (normalizedRaw.startsWith('then ')) {
    normalizedRaw = normalizedRaw.replace(/^then\s+(?:if\s+)?/i, '').trim();
  }
  if (normalizedRaw.startsWith('if ')) {
    normalizedRaw = normalizedRaw.replace(/^if\s+/i, '').trim();
  }

  const binding = params.step as OracleEffectStepThisWayBinding | undefined;
  const committed = evaluateCommittedPredicate(normalizedRaw, ctx,
    params.thisWayAntecedentStepIndex ?? binding?.thisWayAntecedentStepIndex);
  if (committed !== undefined) return committed;

  const countersThisWay = normalizedRaw.match(
    /^you put (one|two|three|four|five|\d+) or more \+1\/\+1 counters on creatures this way$/,
  );
  if (countersThisWay) {
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const need = words[countersThisWay[1]] ?? Number(countersThisWay[1]);
    const placed = ((nextState.battlefield || []) as Array<{ controller?: string; enteredThisTurn?: boolean; type_line?: string; card?: { type_line?: string } }>)
      .filter((perm) => {
        if (String(perm?.controller || '') !== String(controllerId)) return false;
        if (!perm?.enteredThisTurn) return false;
        const line = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
        return /\bcreature\b/.test(line);
      }).length;
    return placed >= need;
  }

  {
    const itsStat = tryEvaluateConditionalItsStatComparison({ ...params, normalizedRaw });
    if (itsStat !== undefined) return itsStat;
  }

  {
    const sourceLastKnown = tryEvaluateConditionalSourceLastKnown({ ...params, normalizedRaw });
    if (sourceLastKnown !== undefined) return sourceLastKnown;
  }

  {
    const castFlagOrKeyword = tryEvaluateConditionalSpellCastFlagOrKeyword({
      nextState,
      ctx,
      normalizedRaw,
    });
    if (castFlagOrKeyword !== undefined) return castFlagOrKeyword;
  }

  {
    const differentNames = tryEvaluateWinIfControlDifferentNames(params);
    if (differentNames !== undefined) return differentNames;
  }

  {
    const sameNameCast = tryEvaluateWinIfCastSameNameThisGame(params);
    if (sameNameCast !== undefined) return sameNameCast;
  }

  {
    const unlessPayYouDo = tryEvaluateConditionalUnlessPayYouDoOtherwise({
      ...params,
      evaluateRecursive: evaluateConditionalWrapperCondition,
    });
    if (unlessPayYouDo !== undefined) return unlessPayYouDo;
  }

  {
    const creaturesDied = tryEvaluateConditionalCreaturesDiedThisTurn({
      ...params,
      evaluateRecursive: evaluateConditionalWrapperCondition,
    });
    if (creaturesDied !== undefined) return creaturesDied;
  }

  {
    const kicked = tryEvaluateConditionalKicked({
      ...params,
      evaluateRecursive: evaluateConditionalWrapperCondition,
    });
    if (kicked !== undefined) return kicked;
  }

  {
    const stillOnTop = tryEvaluateConditionalStillOnTopOfLibrary({
      normalizedRaw,
      nextState,
      controllerId,
      ctx,
    });
    if (stillOnTop !== undefined) return stillOnTop;
  }

  {
    const youHaveGraveyard = tryEvaluateConditionalYouHaveGraveyard({
      ...params,
      evaluateRecursive: evaluateConditionalWrapperCondition,
    });
    if (youHaveGraveyard !== undefined) return youHaveGraveyard;
  }

  {
    const sourceCounters = tryEvaluateSourceCounterThreshold(normalizedRaw, nextState, ctx);
    if (sourceCounters !== undefined) return sourceCounters;
  }

  {
    const discarded = tryEvaluateDiscardedThisTurnCondition(normalizedRaw, nextState, controllerId);
    if (discarded !== undefined) return discarded;
  }

  // Route remaining if/as_long_as clauses through the shared extended evaluator
  // (typed control checks, Amass/Empower-style "you don't control ...", etc.).
  {
    const extended = evaluateExtendedConditionalClause({
      normalizedRaw,
      raw: condition.raw,
      nextState,
      controllerId,
      ctx,
      lastActionOutcome,
      lastMovedCards,
      lastDiscardedCards,
      lastExcessDamageDealtThisWay,
      step: params.step,
    });
    if (extended !== null) return extended;
  }

  return null;
}

export function resolveConditionalReferenceAmount(params: {
  condition: ConditionalCondition;
  nextState: GameState;
  ctx: OracleIRExecutionContext;
}): number | null {
  const { condition, nextState, ctx } = params;
  if (condition.kind !== 'if' && condition.kind !== 'as_long_as') return null;

  // "If it had one or more -1/-1 counters on it, its owner draws that many cards" (Oft-Nabbed Goat): the count
  // on the (last known) referenced object.
  const hadCounters = String(condition.raw || '').trim().toLowerCase().match(/^it had (?:one|a|an|[0-9]+) or more ([a-z0-9/+ -]+?) counters on it$/);
  if (hadCounters) {
    const counterName = String(hadCounters[1] || '').trim();
    const lastKnown = getSourceLastKnownPermanent(nextState, ctx);
    const counters = (lastKnown?.counters || lastKnown?.card?.counters) as Record<string, unknown> | undefined;
    if (counters) {
      const count = Number(counters[counterName] ?? 0);
      return Number.isFinite(count) ? Math.max(0, count) : 0;
    }
    return getSourceCounterCount(nextState, ctx, counterName);
  }

  const battlefield = getProcessedBattlefield(nextState);
  const sourceRef = getContextSourceObject(ctx, (idRaw: string) => findObjectByIdInState(nextState, battlefield, idRaw));
  if (!sourceRef) return null;

  const raw = String(condition.raw || '').trim().toLowerCase();
  if (
    raw === "the result is equal to this vehicle's mana value" ||
    raw === "the result is equal to this permanent's mana value"
  ) {
    const controllerId = String(ctx.controllerId || '').trim();
    const rolled = Number((nextState as any)?.lastDieRollByPlayer?.[controllerId]);
    return Number.isFinite(rolled) ? rolled : null;
  }

  const manaSpentMatch = raw.match(/^([a-z0-9]+)\s+or\s+more\s+mana\s+was\s+spent\s+to\s+cast\s+that\s+spell$/i);
  if (!manaSpentMatch) return null;

  return getAmountOfManaSpent(sourceRef);
}

export function applyConditionalReferenceAmount(step: OracleEffectStep, resolvedAmount: number | null): OracleEffectStep {
  if (resolvedAmount === null || !('amount' in (step as any))) return step;

  const amount = (step as any).amount;
  const raw = String(amount?.raw || '').trim().toLowerCase();
  if (amount?.kind !== 'unknown' || raw !== 'that much') return step;

  return {
    ...(step as any),
    amount: { kind: 'number', value: Math.max(0, resolvedAmount) },
  } as OracleEffectStep;
}
