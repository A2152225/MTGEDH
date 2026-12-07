// rules-engine/src/oracleIRExecutorBridgedDamageAmount.ts
// Damage that goes through the server bridge (proposeTransitions). The executor is the one authority
// for prevention shields: it applies them here first, on its own state copy (one-shot shields are
// used up, "prevent the next N" shields are reduced, and armed "if damage is prevented this way"
// follow-ups are recorded). It then proposes only the damage that is left, marked
// preventionShieldsApplied so the server replacement pipeline does not prevent it again from its
// own copy of the shields. Fully prevented damage is not proposed at all.
// Public entries: PREVENTION_SHIELDS_APPLIED_METADATA_KEY, resolveBridgedDamageAmount.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { previewPreventedDamage } from './oracleIRDamagePrevention';
import { buildEffectBridgeOptions, interceptDamageViaBridge } from './oracleIRExecutorDamageTransitionCommit';

export const PREVENTION_SHIELDS_APPLIED_METADATA_KEY = 'preventionShieldsApplied';

export type BridgedDamageAmount = {
  readonly amount: number;
  readonly halted: boolean;
  readonly usesBridge: boolean;
  /** State after the executor applied the prevention shields (the input state when there is no bridge). */
  readonly state: GameState;
  readonly log: readonly string[];
};

export function resolveBridgedDamageAmount(
  state: GameState,
  amount: number,
  ctx: OracleIRExecutionContext,
  target: {
    targetPlayerId?: PlayerID;
    targetPermanentId?: string;
    targetPermanent?: unknown;
  },
  damageSourceId?: string,
): BridgedDamageAmount {
  const bridgeOptions = buildEffectBridgeOptions(ctx, 'deal_damage');
  if (!bridgeOptions) {
    return { amount, halted: false, usesBridge: false, state, log: [] };
  }

  const prevention = previewPreventedDamage(state, amount, damageSourceId, {
    ...(target.targetPlayerId ? { targetPlayerId: target.targetPlayerId } : {}),
    ...(target.targetPermanentId ? { targetPermanentId: target.targetPermanentId } : {}),
  });
  const preventedState = prevention.state ?? state;
  const remaining = Math.max(0, Number(prevention.remainingDamage) || 0);
  if (remaining <= 0) {
    return { amount: 0, halted: false, usesBridge: true, state: preventedState, log: [...prevention.log] };
  }

  const intercepted = interceptDamageViaBridge({
    state: preventedState,
    amount: remaining,
    stepIndex: Number(bridgeOptions.stepIndex),
    stepKind: 'deal_damage',
    cause: 'oracle_ir:deal_damage',
    ctx: bridgeOptions.ctx,
    targetPlayerId: target.targetPlayerId,
    targetPermanentId: target.targetPermanentId,
    targetPermanent: target.targetPermanent,
    metadata: { [PREVENTION_SHIELDS_APPLIED_METADATA_KEY]: true },
  });

  return {
    amount: intercepted.effectiveAmount,
    halted: intercepted.halted,
    usesBridge: true,
    state: preventedState,
    log: [...prevention.log],
  };
}
