/**
 * Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: counted / compound battlefield tucks onto owners' libraries
 *   (Plow Under, Rebuking Ceremony, Void Stalker).
 * Public entry: tryApplyMoveZoneGuardsFromCountedLibraryTuck
 */

import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { moveBattlefieldPermanentsByIdToOwnersLibraries } from './oracleIRExecutorBattlefieldOps';
import { resolveBoundCountedTargetPermanents } from './oracleIRExecutorBattlefieldCountedTargetsBound';
import { getLibraryPlacement } from './oracleIRExecutorMoveZoneContextualCardResolvers';
import { resolveSelfBattlefieldPermanentId } from './oracleIRExecutorMoveZonePermanentSelectors';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';

export function tryApplyMoveZoneGuardsFromCountedLibraryTuck(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, finalizeAppliedResult, whatText } = args;
  if (step.to !== 'library') return undefined;
  const placement = getLibraryPlacement(step) === 'top' ? 'top' : 'bottom';
  const battlefield = (nextState.battlefield || []) as any[];

  const counted = resolveBoundCountedTargetPermanents(battlefield, whatText, ctx);
  if (counted) {
    if (counted.length === 0) {
      return {
        applied: false,
        message: `Skipped move zone (counted library tuck needs bound targets): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const ids = counted.map((perm) => String(perm?.id || '').trim()).filter(Boolean);
    const result = moveBattlefieldPermanentsByIdToOwnersLibraries(nextState, ids, placement);
    return finalizeAppliedResult({
      state: result.state,
      log: result.log.length > 0 ? result.log : [`Put ${ids.length} permanent(s) on the ${placement} of owners' libraries: ${step.raw}`],
      ...(Array.isArray(result.movedCards) ? { movedCards: result.movedCards } : {}),
    });
  }

  if (/^this creature and target creature$/i.test(whatText)) {
    const sourceId = resolveSelfBattlefieldPermanentId(nextState, 'this creature', ctx)
      || String(ctx.sourceId || '').trim();
    const bound = [
      ...getChosenObjectIds(ctx),
      String(ctx.targetCreatureId || ctx.selectorContext?.targetCreatureId || ctx.targetPermanentId || '').trim(),
    ].filter(Boolean);
    const targetId = bound.find((id) => id !== sourceId) || '';
    const ids = [sourceId, targetId].filter((id) => battlefield.some((perm) => String(perm?.id || '').trim() === id));
    if (!sourceId || !targetId || ids.length < 2) {
      return {
        applied: false,
        message: `Skipped move zone (this creature and target creature need both permanents): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const result = moveBattlefieldPermanentsByIdToOwnersLibraries(nextState, ids, placement);
    return finalizeAppliedResult({
      state: result.state,
      log: result.log.length > 0 ? result.log : [`Put this creature and target creature on the ${placement} of owners' libraries: ${step.raw}`],
      ...(Array.isArray(result.movedCards) ? { movedCards: result.movedCards } : {}),
    });
  }

  const singleControlled = String(whatText || '').trim().match(
    /^(?:a|an|one)\s+(creature|land|artifact|enchantment|planeswalker|permanent)\s+you\s+control$/i,
  );
  if (singleControlled) {
    const wantType = String(singleControlled[1] || 'permanent').toLowerCase();
    const controllerId = String(ctx.controllerId || '').trim();
    const matchesType = (perm: any): boolean => {
      if (wantType === 'permanent') return true;
      const tl = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
      return new RegExp(`\\b${wantType}\\b`).test(tl);
    };
    const eligible = battlefield.filter((perm) => String(perm?.controller || '').trim() === controllerId && matchesType(perm));
    if (eligible.length === 0) {
      return finalizeAppliedResult({ state: nextState, log: [`No ${wantType} controlled to put on ${placement} of library: ${step.raw}`] });
    }
    const chosenIds = [
      ...getChosenObjectIds(ctx),
      String(ctx.targetCreatureId || ctx.selectorContext?.targetCreatureId || ctx.targetPermanentId || '').trim(),
    ].filter(Boolean);
    const picked = chosenIds.find((id) => eligible.some((perm) => String(perm?.id || '').trim() === id))
      || (eligible.length === 1 ? String(eligible[0]?.id || '').trim() : '');
    if (!picked) {
      return {
        applied: false,
        message: `Skipped move zone (choose ${wantType} you control for library ${placement}): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const result = moveBattlefieldPermanentsByIdToOwnersLibraries(nextState, [picked], placement);
    return finalizeAppliedResult({
      state: result.state,
      log: result.log.length > 0 ? result.log : [`Put chosen ${wantType} on the ${placement} of its owner's library: ${step.raw}`],
      ...(Array.isArray(result.movedCards) ? { movedCards: result.movedCards } : {}),
    });
  }

  return undefined;
}
