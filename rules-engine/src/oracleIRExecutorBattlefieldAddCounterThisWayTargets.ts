/**
 * Origin parent: oracleIRExecutorBattlefieldStepHandlers.ts (applyAddCounterStep).
 * Cluster: add_counter targets that refer to permanents changed earlier this
 *   resolution ("each artifact that became a creature this way" — Rise and Shine).
 * Public: resolveAddCounterBecameCreatureThisWayTargets
 */

import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { RecentBattlefieldRuntime } from './oracleIRExecutorBattlefieldStepTypes';

export function isBecameCreatureThisWayAddCounterTarget(
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
): boolean {
  const text = `${String((step.target as { text?: string } | undefined)?.text || '')} ${String(step.raw || '')}`;
  return /\bbecame a creature this way\b/i.test(text);
}

export function resolveAddCounterBecameCreatureThisWayTargets(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  ctx: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime,
): BattlefieldPermanent[] | null {
  if (!isBecameCreatureThisWayAddCounterTarget(step)) return null;
  const ids = Array.from(new Set([
    ...(Array.isArray(runtime?.lastMovedBattlefieldPermanentIds) ? runtime.lastMovedBattlefieldPermanentIds : []),
    ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
    ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
    String(ctx.targetPermanentId || '').trim(),
    String(ctx.targetCreatureId || '').trim(),
  ].map((id) => String(id || '').trim()).filter(Boolean)));
  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
  const byIds = battlefield.filter((permanent) => {
    const id = String(permanent?.id || '').trim();
    if (!id || !ids.includes(id)) return false;
    const typeLine = String(permanent.card?.type_line || (permanent as { type_line?: string }).type_line || '').toLowerCase();
    return /\bartifact\b/.test(typeLine) && /\bcreature\b/.test(typeLine);
  });
  if (byIds.length > 0) return byIds;
  const resolutionSource = String(ctx.sourceId || '').trim() || String(ctx.sourceName || '').trim() || 'oracle';
  const turn = Number((state as any)?.turnNumber ?? (state as any)?.turn ?? 0) || 0;
  return battlefield.filter((permanent) => {
    const stamp = String((permanent as any)?.animatedByResolutionSourceId || '').trim();
    if (!stamp || stamp !== resolutionSource) return false;
    if ((Number((permanent as any)?.animatedByResolutionTurn) || 0) !== turn) return false;
    const typeLine = String(permanent.card?.type_line || (permanent as { type_line?: string }).type_line || '').toLowerCase();
    return /\bartifact\b/.test(typeLine) && /\bcreature\b/.test(typeLine);
  });
}
