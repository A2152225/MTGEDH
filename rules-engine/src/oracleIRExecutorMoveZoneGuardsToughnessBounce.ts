/**
 * Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: bounce all creatures whose toughness is at most the number of
 *   Islands you control (Engulf the Shore).
 * Public entry: tryApplyMoveZoneGuardsFromToughnessBounce
 */

import { readFilterToughness } from './oracleIRFilterPowerToughness';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { moveBattlefieldPermanentsByIdToOwnersHands } from './oracleIRExecutorBattlefieldOps';
import { getExecutorTypeLineLower, hasExecutorClass } from './oracleIRExecutorPermanentUtils';

function currentToughness(perm: any): number {
  const live = readFilterToughness(perm);
  if (live !== null) return live;
  const value = Number(perm?.effectiveToughness ?? perm?.toughness ?? perm?.baseToughness ?? perm?.card?.toughness);
  return Number.isFinite(value) ? value : 0;
}

export function tryApplyMoveZoneGuardsFromToughnessBounce(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, finalizeAppliedResult, whatText, controllerId } = args;
  if (step.to !== 'hand') return undefined;
  if (!/^all creatures with toughness less than or equal to the number of islands you control$/i.test(String(whatText || '').trim())) {
    return undefined;
  }
  const controller = String(controllerId || ctx.controllerId || '').trim();
  const islandCount = ((nextState.battlefield || []) as any[]).filter((perm) => {
    const permController = String(perm?.controller || perm?.controllerId || '').trim();
    if (controller && permController !== controller) return false;
    return /\bisland\b/.test(getExecutorTypeLineLower(perm));
  }).length;
  const targetIds = ((nextState.battlefield || []) as any[])
    .filter((perm) => hasExecutorClass(perm, 'creature') && currentToughness(perm) <= islandCount)
    .map((perm) => String(perm?.id || '').trim())
    .filter(Boolean);
  if (targetIds.length === 0) {
    return finalizeAppliedResult({
      state: nextState,
      log: [`No creatures to return to hand: ${step.raw}`],
    });
  }
  const result = moveBattlefieldPermanentsByIdToOwnersHands(nextState, targetIds);
  return finalizeAppliedResult({
    state: result.state,
    log: result.log.length > 0 ? result.log : [`Returned ${targetIds.length} creature(s) to hand: ${step.raw}`],
  });
}
