/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopLateSteps.ts
 * Cluster: look_permanent — "Look at target face-down creature."
 * Public: applyLookPermanentStep
 * Leaf must not import oracleIRExecutor.ts or oracleIRExecutorMainLoop.ts.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';

export function applyLookPermanentStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'look_permanent' }>,
  ctx: OracleIRExecutionContext,
): PlayerStepHandlerResult {
  const targetId = String(
    ctx.targetPermanentId
    || ctx.targetCreatureId
    || (Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext?.chosenObjectIds[0] : '')
    || '',
  ).trim();
  if (!targetId) {
    return {
      applied: false,
      message: `Skipped look at permanent (needs player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const permanent = (state.battlefield || []).find((entry: any) => String(entry?.id || '').trim() === targetId);
  if (!permanent) {
    return {
      applied: false,
      message: `Skipped look at permanent (target not found): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }
  if (step.faceDownOnly && !(permanent as any).faceDown) {
    return {
      applied: false,
      message: `Skipped look at permanent (target is not face down): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const controllerId = String(ctx.controllerId || '').trim();
  const card = (permanent as any).card || permanent;
  const looked = {
    permanentId: targetId,
    name: String(card?.name || (permanent as any).name || ''),
    oracleText: String(card?.oracle_text || card?.oracleText || ''),
    typeLine: String(card?.type_line || card?.typeLine || ''),
  };
  const previous = ((state as any).lookedAtFaceDownByPlayer && typeof (state as any).lookedAtFaceDownByPlayer === 'object')
    ? { ...(state as any).lookedAtFaceDownByPlayer }
    : {};
  if (controllerId) previous[controllerId] = looked;

  return {
    applied: true,
    state: {
      ...(state as any),
      lookedAtFaceDownByPlayer: previous,
    } as GameState,
    log: [`${controllerId || 'A player'} looks at ${looked.name || 'a face-down permanent'}`],
  };
}
