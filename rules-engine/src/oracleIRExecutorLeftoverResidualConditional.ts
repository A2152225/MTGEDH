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

/**
 * Deferred mana-spend rider: "Add {R} or {G}. If that mana is spent on a creature spell, it gains riot."
 * (Domri, Chaos Bringer) and similar "If that mana is spent on/to cast a <type> spell, it gains <keyword>".
 * The condition is decided later, when the mana is spent, so resolving the ability only records the rider
 * on the controller's mana pool (manaSpendRiders) instead of evaluating it as an unsupported condition.
 */
const MANA_SPEND_RIDER_RE = /^if that mana is spent (?:on|to cast) an? (.+?) spells?,\s*(.+?)\.?$/i;

function tryRecordManaSpendRider(
  step: Extract<OracleEffectStep, { kind: 'conditional' }>,
  state: GameState,
  controllerId: string | undefined,
): { state: GameState; log: string[] } | null {
  const raw = String(step.raw || '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+/g, ' ').trim();
  const match = MANA_SPEND_RIDER_RE.exec(raw);
  if (!match || !Array.isArray(step.steps) || step.steps.length === 0) return null;
  const playerId = String(controllerId || '').trim();
  if (!playerId) return null;
  const rider = {
    spentOn: String(match[1] || '').trim().toLowerCase(),
    effect: String(match[2] || '').trim(),
    raw,
  };
  const pools: Record<string, any> = { ...(((state as any).manaPool || {}) as Record<string, any>) };
  const pool = { ...(pools[playerId] || {}) };
  const existing: any[] = Array.isArray(pool.manaSpendRiders) ? pool.manaSpendRiders : [];
  pool.manaSpendRiders = [...existing, rider];
  pools[playerId] = pool;
  return {
    state: { ...(state as any), manaPool: pools } as GameState,
    log: [playerId + ' records a mana-spend rider: ' + rider.effect + ' (if that mana is spent on a ' + rider.spentOn + ' spell)'],
  };
}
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
  const manaSpendRider = tryRecordManaSpendRider(step, state, controllerId);
  if (manaSpendRider) {
    return {
      repeatApplied: true,
      state: manaSpendRider.state,
      log: manaSpendRider.log,
      condition: true,
      appliedSteps: [step],
    };
  }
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
