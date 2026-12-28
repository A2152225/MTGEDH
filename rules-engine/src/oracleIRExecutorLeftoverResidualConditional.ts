/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopLateSteps.ts
 * Cluster: leftover residual conditional evaluation and repeat-this-process loops.
 * Public: applyLeftoverResidualConditional
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { tryApplyRepeatKeywordCounterProcess } from './oracleIRExecutorKeywordCounterGraveyard';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { evaluateLaterFollowNextCondition } from './oracleIRExecutorLaterFollowNextResidualSteps';
import { evaluateAfterLaterNextCondition } from './oracleIRExecutorAfterLaterNextResidualSteps';
import {
  evaluateNextAfterLaterCondition,
  tryApplyNextAfterLaterResidualStep,
} from './oracleIRExecutorNextAfterLaterResidualSteps';

export type LeftoverResidualConditionalResult = {
  readonly repeatApplied: boolean;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly condition: boolean | null;
  readonly lastMilledCards?: readonly any[];
  readonly lastExiledCards?: readonly any[];
  readonly lastMovedCards?: readonly any[];
  readonly appliedSteps: readonly OracleEffectStep[];
  readonly replayMutations?: readonly OracleIRReplayMutation[];
};

export function applyLeftoverResidualConditional(
  step: Extract<OracleEffectStep, { kind: 'conditional' }>,
  state: GameState,
  controllerId: string | undefined,
  ctx: OracleIRExecutionContext,
  last: {
    readonly lastMovedCards?: readonly any[];
    readonly lastMilledCards?: readonly any[];
    readonly lastExiledCards?: readonly any[];
    readonly lastSacrificedPermanents?: readonly any[];
  },
): LeftoverResidualConditionalResult {
  const merged = {
    ...ctx,
    lastMovedCards: last.lastMovedCards,
    lastMilledCards: last.lastMilledCards,
    lastExiledCards: last.lastExiledCards,
    lastSacrificedPermanents: last.lastSacrificedPermanents,
  };
  const repeatKw = tryApplyRepeatKeywordCounterProcess(state, step, merged);
  if (repeatKw?.applied) {
    return {
      repeatApplied: true,
      state: repeatKw.state,
      log: repeatKw.log,
      condition: true,
      appliedSteps: [step],
    };
  }
  const leftoverRepeat = tryApplyNextAfterLaterResidualStep(state, step, merged);
  if (leftoverRepeat?.applied) {
    return {
      repeatApplied: true,
      state: leftoverRepeat.state || state,
      log: leftoverRepeat.log || [],
      condition: true,
      lastMilledCards: leftoverRepeat.lastMilledCards,
      lastExiledCards: leftoverRepeat.lastExiledCards,
      lastMovedCards: leftoverRepeat.lastMovedCards,
      appliedSteps: step.steps.length > 0 ? step.steps : [step],
      replayMutations: leftoverRepeat.replayMutations,
    };
  }
  const id = String(controllerId || '');
  const condition = evaluateLaterFollowNextCondition(step, state, id, { ...ctx, lastMovedCards: last.lastMovedCards })
    ?? evaluateAfterLaterNextCondition(step, state, id, { ...ctx, lastMovedCards: last.lastMovedCards })
    ?? evaluateNextAfterLaterCondition(step, state, id, merged);
  if (
    ctx.interactivePlayerChoices === true
    && /repeat this process until no one puts a card onto the battlefield/i.test(String(step.raw || step.condition?.raw || ''))
    && ctx.selectorContext
  ) {
    const nextSelector = { ...(ctx.selectorContext as unknown as Record<string, unknown>) };
    delete nextSelector.chosenObjectIds;
    (ctx as unknown as { selectorContext?: Record<string, unknown> }).selectorContext = nextSelector;
  }
  return {
    repeatApplied: false,
    state,
    log: [],
    condition,
    appliedSteps: [],
    replayMutations: [],
  };
}
