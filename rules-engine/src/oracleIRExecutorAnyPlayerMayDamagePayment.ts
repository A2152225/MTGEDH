/**
 * Executor side of the any_player_may damage punisher (see oracleIRAnyPlayerMayDamagePunisher.ts):
 * which players may take the payment, and the source dealing the damage to the one who does.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { applyDealDamageStep } from './oracleIRExecutorDamageStepHandlers';
import type { AnyPlayerMayPayerScope } from './oracleIRAnyPlayerMayDamagePunisher';

/** Players allowed to take the payment, given the step's payer scope. */
export function filterAnyPlayerMayPayersByScope(
  step: OracleEffectStep,
  ordered: readonly PlayerID[],
  ctx: OracleIRExecutionContext,
): PlayerID[] {
  const scope = (step as any).payerScope as AnyPlayerMayPayerScope | undefined;
  if (!scope || scope === 'any') return [...ordered];
  const controllerId = String(ctx.controllerId || '').trim();
  const opponents = ordered.filter((id) => String(id) !== controllerId);
  if (scope === 'opponents') return opponents;
  const targetId = String(
    (ctx as any).targetOpponentId
      || ctx.targetPlayerId
      || (ctx.selectorContext as any)?.targetOpponentId
      || (ctx.selectorContext as any)?.targetPlayerId
      || '',
  ).trim();
  return opponents.filter((id) => String(id) === targetId);
}

/** The source deals the damage to the paying player (prevention and replacement still apply). */
export function applyAnyPlayerMayDamagePayment(
  state: GameState,
  playerId: PlayerID,
  amount: number,
  ctx: OracleIRExecutionContext,
): { state: GameState; log: string[]; ok: boolean; message?: string } {
  if (!Number.isFinite(amount) || amount <= 0) return { state, log: [], ok: false, message: 'invalid damage payment' };
  const damageStep = {
    kind: 'deal_damage',
    amount: { kind: 'number', value: amount },
    target: { kind: 'raw', text: 'target player' },
    raw: 'deal ' + amount + ' damage to target player',
  } as Extract<OracleEffectStep, { kind: 'deal_damage' }>;
  const damageCtx = {
    ...ctx,
    targetPlayerId: playerId,
    selectorContext: { ...(ctx.selectorContext || {}), targetPlayerId: playerId },
  } as OracleIRExecutionContext;
  const result = applyDealDamageStep(state, damageStep, damageCtx) as any;
  if (!result?.applied || !result.state) {
    return { state, log: [], ok: false, message: 'damage payment could not be applied' };
  }
  return { state: result.state, log: [...(result.log || []), playerId + ' was dealt ' + amount + ' damage'], ok: true };
}
