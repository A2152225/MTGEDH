// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: applyDestroyStep.
// Public entry: applyDestroyStep.

import type { GameState, BattlefieldPermanent } from '../../shared/src';
import { getMarkedDamage } from '../../shared/src/markedDamage.js';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { hasStaticRegenerateInsteadOfDestroy, staticRegeneratedCopy } from './staticRegenerateInsteadOfDestroy';
import { hasExplicitTargetBinding, resolveDestroyTargets } from './oracleIRExecutorBattlefieldDestroyTargets';
import {
  buildPermanentCardWithStats,
  oracleIrBattlefieldRemovalOptions,
} from './oracleIRExecutorBattlefieldRemovalHelpers';
import { filterIllegalDirectTargetPermanents } from './oracleIRExecutorBattlefieldSubtypeCompoundResolvers';
import { normalizeBattlefieldTargetReferenceText } from './oracleIRExecutorBattlefieldTargetReferenceText';
import { finalizeBattlefieldRemoval } from './oracleIRExecutorBattlefieldOps';
import {
  getAvailableShields,
  processDestructionWithRegeneration,
} from './keywordAbilities/regeneration';
import { trySpecialDestroyStep } from './oracleIRExecutorSpecialTargetHandlers';
import { bridgedZoneStepResult } from './oracleIRStepLedgerRuntime';
import { executorPermanentHasIndestructible } from './oracleIRExecutorBattlefieldIndestructible';
import { buildBattlefieldDestroyReplayMutations } from './oracleIRReplayMutations';
import { snapshotBattlefieldRemoval } from './oracleIRSnapshotFactory';
import { keeperDestroySelection } from './oracleIRChoosePermanentKeeper';

export function applyDestroyStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'destroy' }>,
  ctx: OracleIRExecutionContext
): BattlefieldStepHandlerResult {
  const keptOut = keeperDestroySelection(state.battlefield || [], step);
  if (keptOut && keptOut.length === 0) return { applied: true, state, committedSubjects: [], log: ['No other permanents to destroy'] };
  const special = keptOut ? null : trySpecialDestroyStep(state, step, ctx);
  if (special) return special;

  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const resolvedTargets = keptOut ?? resolveDestroyTargets(battlefield, step, ctx);
  const targetText = String((step.target as any)?.text || step.raw || '');
  // "Destroy target creature" is a targeted spell/ability, so hexproof, protection, and
  // color-qualified shields (Autumn's Veil, Spellbane Centaur) can make the bound object illegal.
  const toRemove = /\btarget\b/i.test(targetText)
    ? filterIllegalDirectTargetPermanents(resolvedTargets, ctx, state)
    : resolvedTargets;
  if (toRemove.length === 0) {
    const rawTargetText = String((step.target as any)?.text || step.raw || '');
    let targetText = normalizeBattlefieldTargetReferenceText(rawTargetText)
      .replace(/\s+unless\s+that\s+player\s+pays\b.*$/i, '')
      .replace(/,\s*where\s+x\s+is\b.*$/i, '')
      .replace(/\s+they can't be regenerated$/i, '')
      .trim();
    if (
      /^(?:all|each|up to (?:one|x)|any number of|the creature with the least power|one of them at random)\b/i.test(targetText) ||
      /^destroy all\b/i.test(String(step.raw || ''))
    ) {
      return { applied: true, state, committedSubjects: [], log: ['No matching permanents to destroy'] };
    }
    if (
      /(?:destroy\s+)?two target (?:creatures?(?: and\/or lands)?|permanents?)(?: you control)?/i.test(
        `${targetText} ${String(step.raw || '')}`,
      )
    ) {
      return {
        applied: false,
        message: `Skipped destroy (requires choosing two targets): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    if (
      resolvedTargets.length === 0
      && /^target\b/i.test(targetText)
      && hasExplicitTargetBinding(ctx)
    ) {
      // CR 608.2b: the only chosen target is illegal, so this instruction does nothing.
      return { applied: true, state, committedSubjects: [], log: [`Destroy target is illegal; nothing destroyed: ${step.raw}`] };
    }
    if (/\btarget\b/i.test(`${targetText} ${String(step.raw || '')}`)) {
      return {
        applied: false,
        message: `Skipped destroy (requires choosing a target): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    if (
      /if\s+it\s+has\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+or\s+more\b/i.test(
        rawTargetText
      )
    ) {
      return { applied: true, state, committedSubjects: [], log: ['Destroy condition not met'] };
    }
    if (
      /\bif its mana value is (?:\d+|x) or less(?: instead)?$/i.test(targetText) ||
      /\bthat artifact if its mana value is (?:\d+|x) or less(?: instead)?$/i.test(rawTargetText)
    ) {
      return { applied: true, state, committedSubjects: [], log: ['Destroy mana-value condition not met or artifact already gone'] };
    }
    const normDest = targetText.replace(/\u2019/g, "'").trim().toLowerCase();
    if (normDest === 'those creatures' || normDest === 'the chosen permanents') {
      const ids = new Set([
        ...(Array.isArray((ctx as any).thoseCreatureIds) ? (ctx as any).thoseCreatureIds : []),
        ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
        ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
      ].map((id: unknown) => String(id || '').trim()).filter(Boolean));
      const matched = battlefield.filter((perm: any) => ids.has(String(perm?.id || '').trim()));
      if (matched.length === 0) return { applied: true, state, committedSubjects: [], log: ['No matching permanents to destroy'] };
      const matchedIds = new Set(matched.map((p: any) => String(p?.id || '').trim()));
      const keptNow = battlefield.filter((p: any) => !matchedIds.has(String(p?.id || '').trim()));
      const res = finalizeBattlefieldRemoval(state, matched, matchedIds, keptNow, 'graveyard', 'destroyed', oracleIrBattlefieldRemovalOptions(ctx, 'destroy'));
      return bridgedZoneStepResult(ctx, { applied: true, committedSubjects: [], state: res.state, log: res.log });
    }
    const nLands = normDest.match(/^(one|two|three|four|five|\d+) lands you control$/);
    if (nLands) {
      const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
      const need = words[nLands[1]!] ?? Number(nLands[1]);
      const myLands = battlefield.filter((p: any) => String(p?.controller || '').trim() === String(ctx.controllerId || '').trim() && /\bland\b/i.test(String(p?.card?.type_line || p?.type_line || '')));
      if (myLands.length <= need) {
        if (myLands.length === 0) return { applied: true, state, committedSubjects: [], log: ['No lands controlled to destroy'] };
        const landIds = new Set(myLands.map((p: any) => String(p?.id || '').trim()));
        const keptNow = battlefield.filter((p: any) => !landIds.has(String(p?.id || '').trim()));
        const res = finalizeBattlefieldRemoval(state, myLands, landIds, keptNow, 'graveyard', 'destroyed', oracleIrBattlefieldRemovalOptions(ctx, 'destroy'));
        return bridgedZoneStepResult(ctx, { applied: true, committedSubjects: [], state: res.state, log: res.log });
      }
    }
    return {
      applied: false,
      message: `Skipped destroy (unsupported target): ${step.raw}`,
      reason: 'unsupported_target',
    };
  }

  const log: string[] = [];
  // CR 702.12: indestructible is still a legal target; the destroy instruction is a no-op.
  // Special "destroy a permanent with indestructible" cards are handled above.
  const destroyable = toRemove.filter((perm) => {
    if (!executorPermanentHasIndestructible(perm, battlefield, state)) return true;
    const name = String((perm as any)?.card?.name || (perm as any)?.name || perm.id || 'permanent');
    log.push(`${name} is indestructible and wasn't destroyed`);
    return false;
  });
  if (destroyable.length === 0) {
    return { applied: true, state, committedSubjects: [], log };
  }

  const removed: BattlefieldPermanent[] = [];
  const removedIds = new Set<string>();
  let nextShields = Array.isArray((state as any).regenerationShields)
    ? [...((state as any).regenerationShields as any[])]
    : [];
  const regeneratedById = new Map<string, BattlefieldPermanent>();

  for (const perm of destroyable) {
    const permanentId = String((perm as any)?.id || '').trim();
    if (step.cantBeRegenerated) {
      removed.push(perm);
      removedIds.add(permanentId);
      continue;
    }
    if (hasStaticRegenerateInsteadOfDestroy(perm)) {
      regeneratedById.set(permanentId, staticRegeneratedCopy(perm));
      log.push(`${String((perm as any)?.card?.name || permanentId)} regenerated instead of being destroyed`);
      continue;
    }
    const availableShields = getAvailableShields(permanentId, nextShields as any);
    if (availableShields.length <= 0) {
      removed.push(perm);
      removedIds.add(permanentId);
      continue;
    }

    const damageMarked = getMarkedDamage(perm);
    const isInCombat = Boolean(
      (perm as any)?.attacking ||
      (perm as any)?.attackingPlayerId ||
      (perm as any)?.defendingPlayerId ||
      (Array.isArray((perm as any)?.blocking) && (perm as any).blocking.length > 0) ||
      (Array.isArray((perm as any)?.blockedBy) && (perm as any).blockedBy.length > 0)
    );
    const regeneration = processDestructionWithRegeneration(
      permanentId,
      nextShields as any,
      Boolean((perm as any)?.tapped),
      damageMarked,
      isInCombat
    );

    nextShields = [...regeneration.updatedShields];
    if (!regeneration.wasRegenerated) {
      removed.push(perm);
      removedIds.add(permanentId);
      continue;
    }

    regeneratedById.set(permanentId, {
      ...(perm as any),
      tapped: regeneration.permanentTapped,
      markedDamage: 0,
      damageMarked: 0,
      damage: 0,
      counters: {
        ...(((perm as any)?.counters || {}) as Record<string, number>),
        damage: 0,
      },
      attacking: undefined,
      attackingPlayerId: undefined,
      defendingPlayerId: undefined,
      blocking: undefined,
      blockedBy: undefined,
    } as BattlefieldPermanent);
  }

  const kept = battlefield
    .filter(perm => !removedIds.has(String((perm as any)?.id || '').trim()))
    .map(perm => regeneratedById.get(String((perm as any)?.id || '').trim()) ?? perm);
  const stateWithShields = {
    ...(state as any),
    regenerationShields: nextShields,
  } as GameState;

  if (regeneratedById.size > 0) {
    log.push(`Regenerated ${regeneratedById.size} permanent(s) instead of destroying them`);
  }

  if (removed.length === 0) {
    return {
      applied: true,
      committedSubjects: [],
      state: {
        ...(stateWithShields as any),
        battlefield: kept,
      } as GameState,
      log,
    };
  }

  const snapshots = snapshotBattlefieldRemoval(ctx, state, removed, 'destroy');
  const result = finalizeBattlefieldRemoval(stateWithShields, removed, removedIds, kept, 'graveyard', 'destroyed', oracleIrBattlefieldRemovalOptions(ctx, 'destroy'));
  const remaining = new Set(result.state.battlefield.map(p => p.id));
  const committed = removed.filter(p => !remaining.has(p.id));
  const movedCards = committed
    .filter(perm => !(perm as any).isToken)
    .map(perm => buildPermanentCardWithStats(perm, 'graveyard'));
  const replayMutations = buildBattlefieldDestroyReplayMutations(committed, { before: state, after: result.state });
  return bridgedZoneStepResult(ctx, {
    applied: true,
    committedSubjects: snapshots.filter(s => !remaining.has(s.objectId)),
    state: result.state,
    log: [...log, ...result.log],
    ...(movedCards.length > 0 ? { lastMovedCards: movedCards } : {}),
    ...(replayMutations.length > 0 ? { replayMutations } : {}),
  });
}
