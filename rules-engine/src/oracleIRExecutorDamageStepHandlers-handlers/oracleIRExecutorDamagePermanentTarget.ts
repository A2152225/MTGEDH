/**
 * Origin parent: oracleIRExecutorDamageStepHandlers.ts
 * Cluster moved: resolveSinglePermanentDamageTargetId
 * Public: resolveSinglePermanentDamageTargetId
 */

import type { GameState } from '../../../shared/src';
import type { OracleEffectStep } from '../oracleIR';
import type { OracleIRExecutionContext } from '../oracleIRExecutionTypes';
import { hasExecutorClass } from '../oracleIRExecutorPermanentUtils';

export function resolveSinglePermanentDamageTargetId(
  state: GameState,
  target: Extract<OracleEffectStep, { kind: 'deal_damage' }>['target'],
  ctx: OracleIRExecutionContext
): string | undefined {
  if (target.kind !== 'raw') return undefined;

  const targetText = String(target.text || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]$/, '');
  if (
    targetText !== 'any target'
    && targetText !== 'target'
    && targetText !== 'the permanent or player'
    && targetText !== 'that permanent or player'
    && targetText !== 'that permanent'
  ) return undefined;

  const asId = (value: unknown): string => {
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
    return String((value as { id?: string; permanentId?: string } | null)?.id
      || (value as { permanentId?: string } | null)?.permanentId
      || '').trim();
  };
  const candidateIds = [
    String(ctx.targetPermanentId || '').trim(),
    String(ctx.targetCreatureId || '').trim(),
    String(ctx.selectorContext?.targetPermanentId || '').trim(),
    ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []).map(asId),
    ...(Array.isArray((ctx as { targetIds?: readonly unknown[] }).targetIds) ? (ctx as { targetIds?: readonly unknown[] }).targetIds! : []).map(asId),
    ...(Array.isArray((ctx as { targets?: readonly unknown[] }).targets) ? (ctx as { targets?: readonly unknown[] }).targets! : []).map(asId),
  ].filter(Boolean);

  if (candidateIds.length === 0) return undefined;

  const rawLower = String((ctx as any)?.currentStepRaw || '').trim().toLowerCase();
  if (/target creature/.test(rawLower) || /dealt to target creature/.test(rawLower)) {
    return candidateIds[0];
  }

  const battlefield = (state.battlefield || []) as any[];
  for (const candidateId of candidateIds) {
    const matched = battlefield.find(permanent => String((permanent as any)?.id || '').trim() === candidateId);
    if (!matched) continue;
    if (
      hasExecutorClass(matched, 'creature') ||
      hasExecutorClass(matched, 'planeswalker') ||
      hasExecutorClass(matched, 'battle')
    ) {
      return candidateId;
    }
  }

  return undefined;
}

