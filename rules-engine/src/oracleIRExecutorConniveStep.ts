// Origin parent: oracleIRExecutorPlayerExploreLifeDrawSteps.ts
// Connive step: draw, discard, and add +1/+1 counters for discarded nonland cards.

import { applyBatch105PreConniveDraw } from './batch105ConniveReplacement';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolveBoundSelfOrSourceCreatureTargetId } from './oracleIRExecutorBoundSelfCreatureTarget';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';
import type { ModifyPtRuntime } from './oracleIRExecutorModifyPtStepHandlers';
import { filterChosenHandCardIds, getNormalizedChosenIds } from './oracleIRExecutorPlayerStepShared';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';
import {
  discardCardsForPlayer,
  discardSpecificCardsForPlayer,
  drawCardsForPlayer,
  getCardTypeLineLower,
  quantityToNumber,
} from './oracleIRExecutorPlayerUtils';
import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';

export function applyConniveStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'connive' }>,
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime
): PlayerStepHandlerResult {
  const targetId = resolveBoundSelfOrSourceCreatureTargetId(state, step.target, ctx);
  const controllerId = (String(ctx.controllerId || 'p1').trim() || 'p1') as PlayerID;

  let amount =
    resolveOracleQuantity(state, controllerId, step.amount, ctx, {
      targetCreatureId: targetId,
      runtime,
    }) ?? quantityToNumber(step.amount, ctx);

  if (amount === null) {
    const raw = String(step.amount?.kind === 'reference_amount' ? step.amount.raw : step.raw || '');
    const whereMatch = raw.match(/where x is (.+)$/i);
    if (whereMatch) {
      amount = evaluateModifyPtWhereX(
        state,
        controllerId,
        `X is ${String(whereMatch[1] || '').trim()}`,
        targetId,
        ctx,
        runtime
      );
    }
  }

  if (amount === null) {
    return {
      applied: false,
      message: `Skipped connive (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  if (!targetId) {
    return {
      applied: false,
      message: `Skipped connive (requires deterministic target): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'ambiguous' },
    };
  }

  if (amount <= 0) {
    return {
      applied: true,
      state,
      log: [`${String(step.raw || 'connive')}: 0`],
    };
  }

  const battlefield = [...((state.battlefield || []) as any[])];
  const targetIndex = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === targetId);
  if (targetIndex < 0) {
    return {
      applied: false,
      message: `Skipped connive (target not on battlefield): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const target = battlefield[targetIndex] as any;
  const targetControllerId = String(target?.controller || ctx.controllerId || '').trim();
  const preConnive = applyBatch105PreConniveDraw(state, target, targetControllerId as PlayerID);
  state = preConnive.state;
  const player = state.players.find((p: any) => String(p?.id || '').trim() === targetControllerId) as any;
  if (!player) {
    return {
      applied: false,
      message: `Skipped connive (controller not found): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const handLength = Array.isArray(player.hand) ? player.hand.length : 0;
  const libraryLength = Array.isArray(player.library) ? player.library.length : 0;
  let chosenIds = [...filterChosenHandCardIds(state, targetControllerId as PlayerID, getNormalizedChosenIds(ctx))];
  if (chosenIds.length > amount) {
    chosenIds = chosenIds.slice(0, amount);
  }
  if (chosenIds.length > 0 && chosenIds.length !== amount) {
    chosenIds = [];
  }

  if (chosenIds.length > 0) {
    if (chosenIds.length !== amount) {
      return {
        applied: false,
        message: `Skipped connive (expected ${amount} discard choice(s), got ${chosenIds.length}): ${step.raw}`,
        reason: 'failed_to_apply',
        options: { classification: 'invalid_input', persist: false },
      };
    }

    const discardResult = discardSpecificCardsForPlayer(state, targetControllerId as PlayerID, chosenIds);
    if (!discardResult.applied) {
      return {
        applied: false,
        message: `Skipped connive (invalid discard choice): ${step.raw}`,
        reason: 'failed_to_apply',
        options: { classification: 'invalid_input', persist: false },
      };
    }

    const discardedNonlands = discardResult.discardedCards.filter((card: any) => !getCardTypeLineLower(card).includes('land')).length;
    let nextState = discardResult.state as GameState;
    const log = [...discardResult.log];

    if (discardedNonlands > 0) {
      const counters = { ...((target?.counters || {}) as Record<string, number>) };
      const currentCount = Number(counters['+1/+1'] ?? 0);
      counters['+1/+1'] = (Number.isFinite(currentCount) ? currentCount : 0) + discardedNonlands;
      battlefield[targetIndex] = {
        ...target,
        counters,
      };
      nextState = { ...(nextState as any), battlefield } as GameState;
      log.push(`Added ${discardedNonlands} +1/+1 counter(s) to ${targetId}`);
    }

    return {
      applied: true,
      state: nextState,
      log,
      lastDiscardedCardCount: discardResult.discardedCount,
      lastDiscardedCards: discardResult.discardedCards,
      lastMovedCards: discardResult.discardedCards,
    };
  }

  const drawnCount = Math.min(amount, Math.max(0, libraryLength));
  if (handLength + drawnCount < amount) {
    return {
      applied: false,
      message: `Skipped connive (not enough cards to discard): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const drawResult = drawCardsForPlayer(state, targetControllerId as PlayerID, amount);
  const playerAfterDraw = drawResult.state.players.find((entry: any) => String(entry?.id || '').trim() === targetControllerId) as any;
  const handAfterDraw = Array.isArray(playerAfterDraw?.hand) ? playerAfterDraw.hand : [];

  if (handAfterDraw.length > amount) {
    return {
      applied: false,
      state: drawResult.state,
      message: `Skipped connive (requires discard choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const discardResult = discardCardsForPlayer(drawResult.state, targetControllerId as PlayerID, amount);
  const discardedNonlands = discardResult.discardedCards.filter((card: any) => !getCardTypeLineLower(card).includes('land')).length;
  const log = [...drawResult.log, ...discardResult.log];

  if (discardedNonlands > 0) {
    const counters = { ...((target?.counters || {}) as Record<string, number>) };
    const currentCount = Number(counters['+1/+1'] ?? 0);
    counters['+1/+1'] = (Number.isFinite(currentCount) ? currentCount : 0) + discardedNonlands;
    battlefield[targetIndex] = {
      ...target,
      counters,
    };
    return {
      applied: true,
      state: { ...(discardResult.state as any), battlefield } as GameState,
      log: [...log, `Added ${discardedNonlands} +1/+1 counter(s) to ${targetId}`],
      lastDiscardedCardCount: discardResult.discardedCount,
      lastDiscardedCards: discardResult.discardedCards,
      lastMovedCards: discardResult.discardedCards,
    };
  }

  return {
    applied: true,
    state: discardResult.state,
    log,
    lastDiscardedCardCount: discardResult.discardedCount,
    lastDiscardedCards: discardResult.discardedCards,
    lastMovedCards: discardResult.discardedCards,
  };
}
