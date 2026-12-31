import type { GameState, PlayerID } from '../../../shared/src';
import type { OracleIRExecutionContext } from '../oracleIRExecutionTypes';
import { createTargetDamagePreventionEffect, registerDamagePreventionEffect } from '../oracleIRDamagePrevention';
import { quantityToNumber } from '../oracleIRExecutorPlayerUtils';

export function tryApplyBoundDividedPrevention(state: GameState, step: any, ctx: OracleIRExecutionContext) {
  if (!Array.isArray(step?.boundPreventionTargetIds)) return null;
  const total = Math.max(0, Math.floor(Number(quantityToNumber(step.amount, ctx) ?? 0)));
  const ids: string[] = Array.from(new Set((step.boundPreventionTargetIds as string[]).map(String)));
  const division = (ctx as any).damageDivisionByTargetId as Record<string, number> | undefined;
  let next = state;
  const logs: string[] = [];
  ids.forEach((id, index) => {
    const amount = division && ids.length > 0 && Object.keys(division).length > 0
      ? Math.max(0, Math.floor(Number(division[id] || 0)))
      : Math.floor(total / ids.length) + (index < total % ids.length ? 1 : 0);
    if (amount <= 0) return;
    const player = ((state as any).players || []).some((p: any) => String(p?.id) === id);
    const permanent = ((state as any).battlefield || []).some((p: any) => String(p?.id) === id);
    if (!player && !permanent) return;
    next = registerDamagePreventionEffect(next, createTargetDamagePreventionEffect({
      state: next,
      sourceId: ctx.sourceId,
      sourceName: ctx.sourceName,
      controllerId: ctx.controllerId,
      ...(player ? { targetPlayerId: id as PlayerID } : { targetPermanentId: id }),
      amount,
      description: 'Prevent the next ' + amount + ' damage to ' + id + ' this turn (divided prevention)',
    }));
    logs.push('Prevent the next ' + amount + ' damage to ' + id + ' this turn');
  });
  return { applied: true as const, state: next, log: logs.length ? logs : ['No damage prevention assigned'] };
}
