/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: applyOracleIRStepsToGameStateImpl switch cases for Phase 4
 *   leftover choice families (each-player choose-then-destroy-rest, secret
 *   opponent damage matrix, mill-from-among may-cast, may-reveal four-zone
 *   named-copy win).
 * Public: tryApplyMainLoopChoiceFamilySteps
 */

import type { OracleEffectStep } from './oracleIR';
import { applyEachPlayerChooseThenDestroyRestStep } from './oracleIRExecutorEachPlayerChooseDestroyRest';
import { applyEachPlayerChooseThenSacrificeRestStep } from './oracleIRExecutorEachPlayerChooseSacrificeRest';
import { applyMayCastFromAmongStep } from './oracleIRExecutorMayCastFromAmong';
import { applyMayRevealHandWinIfOwnNamedStep } from './oracleIRExecutorMayRevealHandWinIfOwnNamed';
import { applyOpponentMayCastFromHandCopyOrDrawStep } from './oracleIRExecutorOpponentMayCastFromHand';
import { applyTargetedPlayerActionStep } from './oracleIRExecutorTargetedPlayerAction';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import { applySecretEachPlayerNumberStep } from './oracleIRExecutorSecretEachPlayerNumber';
import { applySecretOpponentChoiceDamageStep } from './oracleIRExecutorSecretOpponentChoiceDamage';

export function tryApplyMainLoopChoiceFamilySteps(
  ctx: MainLoopStepFamilyCtx,
  step: OracleEffectStep,
): true | undefined {
  switch (step.kind) {
    case 'each_player_choose_then_destroy_rest': {
      const result = applyEachPlayerChooseThenDestroyRestStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'each_player_choose_then_sacrifice_rest': {
      const result = applyEachPlayerChooseThenSacrificeRestStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'secret_opponent_choice_damage': {
      const result = applySecretOpponentChoiceDamageStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'secret_each_player_number': {
      const result = applySecretEachPlayerNumberStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'may_cast_from_among': {
      const result = applyMayCastFromAmongStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'may_reveal_hand_then_win_if_own_named_in_zones': {
      const result = applyMayRevealHandWinIfOwnNamedStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'opponent_may_cast_from_hand_copy_or_draw': {
      const result = applyOpponentMayCastFromHandCopyOrDrawStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result);
      return true;
    }
    case 'targeted_player_action': {
      const result = applyTargetedPlayerActionStep(ctx.nextState, step, ctx.currentCtx);
      ctx.applyHandledStepResult(step, result, (appliedResult) => {
        const chosenIds = Array.isArray(appliedResult.lastMovedBattlefieldPermanentIds)
          ? appliedResult.lastMovedBattlefieldPermanentIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
          : [];
        if (chosenIds.length === 0) return;
        ctx.lastMovedBattlefieldPermanentIds = chosenIds;
        ctx.currentCtx = {
          ...ctx.currentCtx,
          lastMovedBattlefieldPermanentIds: chosenIds,
          targetCreatureId: chosenIds[0],
          targetPermanentId: chosenIds[0],
          selectorContext: {
            ...(ctx.currentCtx.selectorContext || {}),
            chosenObjectIds: chosenIds,
            targetCreatureId: chosenIds[0],
            targetPermanentId: chosenIds[0],
          },
        };
      });
      return true;
    }
    default:
      return undefined;
  }
}
