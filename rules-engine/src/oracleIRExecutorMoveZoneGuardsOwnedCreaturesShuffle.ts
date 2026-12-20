/**
 * Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: each player shuffles all creatures they own into their library
 *   (Collision of Realms).
 * Public entry: tryApplyMoveZoneGuardsFromOwnedCreaturesShuffle
 */

import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { moveBattlefieldPermanentsByIdToOwnersLibraries } from './oracleIRExecutorBattlefieldOps';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';

export function tryApplyMoveZoneGuardsFromOwnedCreaturesShuffle(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, nextState, finalizeAppliedResult, whatText } = args;
  if (step.to !== 'library') return undefined;
  if (!/^all creatures they own$/i.test(String(whatText || '').trim())) return undefined;
  if (!/shuffle/i.test(String(step.raw || ''))) return undefined;
  const creatureIds = ((nextState.battlefield || []) as any[])
    .filter((perm) => hasExecutorClass(perm, 'creature'))
    .map((perm) => String(perm?.id || '').trim())
    .filter(Boolean);
  if (creatureIds.length === 0) {
    return finalizeAppliedResult({
      state: nextState,
      log: [`No creatures to shuffle into libraries: ${step.raw}`],
    });
  }
  const result = moveBattlefieldPermanentsByIdToOwnersLibraries(nextState, creatureIds, 'bottom', { shuffle: true });
  return finalizeAppliedResult({
    state: result.state,
    log: result.log.length > 0 ? result.log : [`Shuffled all creatures they own into their libraries: ${step.raw}`],
    ...(Array.isArray(result.movedCards) ? { movedCards: result.movedCards } : {}),
  });
}
