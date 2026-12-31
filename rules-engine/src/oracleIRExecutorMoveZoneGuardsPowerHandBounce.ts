/**
 * Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: Noetic Scales power-vs-hand bounce and Profaner of the Dead
 *   toughness-vs-exploited bounce.
 * Public entry: tryApplyMoveZoneGuardsFromPowerHandBounce
 */

import { readFilterPower, readFilterToughness } from './oracleIRFilterPowerToughness';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { moveBattlefieldPermanentsByIdToOwnersHands } from './oracleIRExecutorBattlefieldOps';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';

function currentPower(perm: any): number {
  const live = readFilterPower(perm);
  if (live !== null) return live;
  const value = Number(perm?.effectivePower ?? perm?.power ?? perm?.basePower ?? perm?.card?.power);
  return Number.isFinite(value) ? value : 0;
}

function currentToughness(perm: any): number {
  const live = readFilterToughness(perm);
  if (live !== null) return live;
  const value = Number(perm?.effectiveToughness ?? perm?.toughness ?? perm?.baseToughness ?? perm?.card?.toughness);
  return Number.isFinite(value) ? value : 0;
}

function handCountForPlayer(state: any, playerId: string): number {
  const player = ((state.players || []) as any[]).find((entry) => String(entry?.id || '').trim() === playerId);
  const fromPlayer = Array.isArray(player?.hand) ? player.hand.length : 0;
  if (fromPlayer > 0) return fromPlayer;
  const zoneHand = state?.zones?.[playerId]?.hand;
  return Array.isArray(zoneHand) ? zoneHand.length : fromPlayer;
}

function exploitedToughness(ctx: any): number {
  const snapshot = ctx?.lastSacrificedPermanents?.[0]
    || ctx?.sourceLastKnownPermanent
    || ctx?.selectorContext?.exploitedCreature;
  return currentToughness(snapshot || {});
}

export function tryApplyMoveZoneGuardsFromPowerHandBounce(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, finalizeAppliedResult, whatText, controllerId } = args;
  if (step.to !== 'hand') return undefined;
  const what = String(whatText || '').trim();

  if (/^each creature that player controls with power greater than the number of cards in their hand$/i.test(what)) {
    const targetIds = ((nextState.battlefield || []) as any[])
      .filter((perm) => {
        if (!hasExecutorClass(perm, 'creature')) return false;
        const owner = String(perm?.controller || perm?.controllerId || '').trim();
        return currentPower(perm) > handCountForPlayer(nextState, owner);
      })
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

  if (/^all creatures your opponents control with toughness less than the exploited creature's toughness$/i.test(what)) {
    const controller = String(controllerId || ctx.controllerId || '').trim();
    const toughness = exploitedToughness(ctx);
    const targetIds = ((nextState.battlefield || []) as any[])
      .filter((perm) => {
        if (!hasExecutorClass(perm, 'creature')) return false;
        const owner = String(perm?.controller || perm?.controllerId || '').trim();
        if (controller && owner === controller) return false;
        return currentToughness(perm) < toughness;
      })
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

  return undefined;
}
