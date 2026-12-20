/**
 * Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: put each card exiled with the source onto the bottom of its owner's
 *   library (Trial of a Time Lord).
 * Public entry: tryApplyMoveZoneGuardsFromExiledWithLibraryBottom
 */

import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { findCardsExiledWithSource, moveTargetedCardFromExile } from './oracleIRExecutorZoneOps';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';

export function tryApplyMoveZoneGuardsFromExiledWithLibraryBottom(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText } = args;
  if (step.to !== 'library') return undefined;
  if (step.libraryPlacement !== 'bottom' && !/bottom/i.test(String(step.toRaw || ''))) return undefined;
  if (!/^all cards exiled with it$/i.test(String(whatText || '').trim())) return undefined;
  const sourceId = String(ctx.sourceId || '').trim();
  const matches = findCardsExiledWithSource(nextState, sourceId, { cardType: 'any' });
  if (matches.length === 0) {
    return buildAppliedResult({
      state: nextState,
      log: [`No cards exiled with source: ${step.raw}`],
    });
  }
  let workingState = nextState;
  const combinedLog: string[] = [];
  for (const match of matches) {
    const result = moveTargetedCardFromExile(workingState, match.playerId, match.cardId, 'any', 'library_bottom');
    if (result.kind !== 'applied') continue;
    workingState = result.state;
    combinedLog.push(...(result.log || []));
  }
  return buildAppliedResult({
    state: workingState,
    log: combinedLog.length > 0 ? combinedLog : [`Put cards exiled with source on the bottom of their libraries: ${step.raw}`],
  });
}
