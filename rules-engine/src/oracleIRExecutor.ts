import { enterFilterStatScope, leaveFilterStatScope } from './oracleIRFilterPowerToughness';
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import { buildOracleIRExecutionContext } from './oracleIRExecutorExecutionContext';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionEventHint,
  OracleIRExecutionOptions,
  OracleIRExecutionResult,
  OracleIRSelectorContext,
} from './oracleIRExecutionTypes';
import { applyOracleIRStepsToGameStateImpl } from './oracleIRExecutorMainLoop';
import {
  popActiveOracleIrBattlefieldRemovalContext,
  pushActiveOracleIrBattlefieldRemovalContext,
} from './oracleIRExecutorBattlefieldOps';

export type {
  OracleIRExecutionContext,
  OracleIRExecutionEventHint,
  OracleIRExecutionOptions,
  OracleIRExecutionResult,
  OracleIRSelectorContext,
} from './oracleIRExecutionTypes';
export type {
  OracleIRPendingTransition,
  OracleIRTransitionKind,
  RuntimeObjectSnapshot,
  RuntimeObjectZone,
  ThisWayReference,
  ThisWayTrait,
} from './oracleIRTransitionTypes';
export type { OracleIRServerExecutionBridge } from './oracleIRServerBridge';
export {
  resolveThisWayTrait,
  resolveGreatestPowerExiledThisWay,
  resolveGreatestManaValueExiledThisWay,
  resolveTotalPowerExiledThisWay,
} from './oracleIRThisWayResolver';
export { buildOracleIRExecutionContext } from './oracleIRExecutorExecutionContext';
export { resolveOracleQuantity, resolveOracleQuantityForPlayer } from './oracleIRExecutorResolveQuantity';
export type { ResolveOracleQuantityOptions } from './oracleIRExecutorResolveQuantity';
import { substituteChosenTypeOrKeywordInSteps } from './oracleIRExecutorChosenCardTypeText';
import { prepareLinkedGroupSpellFollowUps } from './oracleIRLinkedGroupSpellFollowUps';

/**
 * Best-effort executor for Oracle Effect IR.
 *
 * Purposefully conservative:
 * - Only applies steps that can be executed without player choices.
 * - Skips optional ("You may") steps unless allowOptional=true.
 * - Skips targeting-dependent steps for now.
 */
export function applyOracleIRStepsToGameState(
  state: GameState,
  steps: readonly OracleEffectStep[],
  ctx: OracleIRExecutionContext,
  options: OracleIRExecutionOptions = {}
): OracleIRExecutionResult {
  pushActiveOracleIrBattlefieldRemovalContext(ctx);
  enterFilterStatScope(state, ctx);
  try {
    return applyOracleIRStepsToGameStateImpl(
      state,
      // "all cards of the chosen type" / "gain that ability" once a type or keyword choice is bound.
      prepareLinkedGroupSpellFollowUps(substituteChosenTypeOrKeywordInSteps(steps, ctx.selectorContext), state),
      ctx,
      options,
      applyOracleIRStepsToGameState
    );
  } finally {
    popActiveOracleIrBattlefieldRemovalContext();
    leaveFilterStatScope();
  }
}
