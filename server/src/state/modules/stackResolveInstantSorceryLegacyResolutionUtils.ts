import type { GameContext } from '../context.js';
import {
  applyInstantSorcerySpecialCaseSpellEffects,
  applyInstantSorceryNibelheimAflameEffect,
} from './stackResolveSpellSpecialCaseUtils.js';
import { tryApplyInstantSorceryUncategorizedSpellFallback } from './stackResolveSpellUncategorizedUtils.js';
import {
  resolveInstantSorceryGraveyardEffectiveOracleText,
  applyInstantSorceryGraveyardZoneChangeAutomation,
} from './stackResolveSpellGraveyardAutomationUtils.js';
import {
  applyInstantSorceryCopyStackSpellRiders,
} from './stackResolveSpellPostCategorizeRidersUtils.js';
import { tryApplyInstantSorceryLegacyBodyHandlers } from './stackResolveInstantSorceryLegacyBodyUtils.js';
import { queueDanceWithCalamityExilePrompt } from './stackResolveSpellLibraryTopPromptUtils.js';
import {
  tryHandleInstantSorceryLegacyModalResolution,
} from './stackResolveSpellLegacyModalUtils.js';
import { finalizeResolvedInstantOrSorceryResolution } from './stackResolveSpellZoneUtils.js';
import { mirrorDeferredResolvedSpellToPlayerZones } from './stackResolveDeferredSpellZoneMirror.js';
import { applyGraveyardPermissionEffectsFromText } from './graveyard-permissions.js';
import { resyncPreparedExileCopiesWithControllers } from './prepared.js';
import { ResolutionQueueManager } from '../resolution/index.js';
import type {
  InstantSorceryPrefaceContinuation,
  InstantSorceryStackResolveOptions,
} from './stackResolveSharedTypes.js';

function deferSpellWhileEffectProgramChoicePending(ctx: GameContext, item: any): boolean {
  const gameId = String((ctx as any).gameId || '').trim();
  const itemId = String(item?.id || '').trim();
  if (!gameId || gameId === 'unknown' || !itemId) return false;
  const pending = ResolutionQueueManager.getQueue(gameId).steps || [];
  // Color choices keep their own stamp-and-resolve finalizer (effectProgramSpellColorChoiceFinalize).
  const waiting = pending.some((step: any) =>
    step?.effectProgramPrompt === true
    && String(step?.spellId || '').trim() === itemId
    && String(step?.type || '') !== 'color_choice');
  if (!waiting) return false;
  const stack = Array.isArray((ctx as any).state?.stack) ? (ctx as any).state.stack : [];
  const entry = stack.find((candidate: any) => String(candidate?.id || '').trim() === itemId);
  if (!entry) return false;
  entry.oracleIrDeferredFinalize = true;
  return true;
}

export function tryResolveInstantSorceryLegacyResolution(
  ctx: GameContext,
  options: InstantSorceryStackResolveOptions,
  preface: InstantSorceryPrefaceContinuation,
): boolean {
  const { controller, card, effectiveCard, item, targets, spellXValue, executeTriggerEffect } = options;
  const bumpSeq = typeof (ctx as any).bumpSeq === 'function' ? (ctx as any).bumpSeq.bind(ctx) : undefined;
  const gameId = (ctx as any).gameId || 'unknown';
  const {
    oracleText,
    oracleTextLower,
    isRiteOfHarmonyStyleWindow,
    isDivineReckoningStyleChoice,
    isPrisonersDilemmaStyleChoice,
    isSummonsOfSarumanStyle,
    isNibelheimAflameStyleSweep,
    hasNibelheimGraveyardRider,
    spellSpec,
    oracleIrSpellHandled,
    skipLegacySpellCategorization,
  } = preface;

  if (oracleIrSpellHandled) {
    if ((item as any)?.oracleIrDeferredFinalize !== true) {
      queueDanceWithCalamityExilePrompt(ctx, controller, effectiveCard);
    }
    const gameId = String((ctx as any).gameId || 'unknown');
    const pendingResolutionSteps = gameId !== 'unknown'
      ? ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0
      : 0;
    if (pendingResolutionSteps > 0) {
      // CR 608.2m: a spell finishes resolving (and moves to the graveyard) only after
      // all of its instructions are carried out. While IR-queued choices are pending,
      // keep the item on the stack; maybeResumeDeferredOracleIrStackSpell finalizes it
      // once the resolution queue empties.
      const state = (ctx as any).state;
      state.stack = state.stack || [];
      state.stack.push({ ...item, oracleIrDeferredFinalize: true });
      resyncPreparedExileCopiesWithControllers(state);
      return true;
    }

    // The primary IR execution has already applied the spell's instructions.
    // Only zone finalization remains; legacy special cases and body handlers
    // would otherwise apply the same text a second time.
    // IR may handle next-cast copy text as copy_spell without stamping delayedSpellCopiesThisTurn.
    // The copy rider still skips Increasing Vengeance-style target copies when IR emitted copy_spell.
    applyInstantSorceryCopyStackSpellRiders(ctx, {
      controller,
      card,
      effectiveCard,
      item,
      oracleText,
      oracleTextLower,
      targets,
      spellXValue,
      uncategorizedSpellFallbackApplied: 0,
      oracleIrSpellHandled: true,
    });
    if ((item as any)?.oracleIrDeferredFinalize !== true) {
      if (finalizeResolvedInstantOrSorceryResolution(ctx, {
        controller,
        card,
        effectiveCard,
        item,
        oracleText,
        oracleTextLower,
      })) {
        bumpSeq?.();
      } else {
        resyncPreparedExileCopiesWithControllers((ctx as any).state);
      }
      return true;
    }
  }

  if ((item as any)?.oracleIrDeferredFinalize === true) {
    const gameIdForDeferred = String((ctx as any).gameId || 'unknown');
    const pendingForDeferred = gameIdForDeferred !== 'unknown'
      ? ResolutionQueueManager.getQueue(gameIdForDeferred).steps?.length ?? 0
      : 0;
    // Auto-pass / stack drain can re-enter resolve while a library_search (etc.) is still
    // open. Re-push and wait instead of finalizing early and leaving sorcery casts blocked
    // or completing the spell before its instructions finish.
    if (pendingForDeferred > 0) {
      const state = (ctx as any).state;
      state.stack = state.stack || [];
      state.stack.push({ ...item, oracleIrDeferredFinalize: true });
      resyncPreparedExileCopiesWithControllers(state);
      return true;
    }
    const finalized = finalizeResolvedInstantOrSorceryResolution(ctx, {
      controller,
      card,
      effectiveCard,
      item,
      oracleText,
      oracleTextLower,
    });
    mirrorDeferredResolvedSpellToPlayerZones(ctx, card);
    if (finalized) {
      bumpSeq?.();
      return true;
    }
    resyncPreparedExileCopiesWithControllers((ctx as any).state);
    return true;
  }

  applyInstantSorcerySpecialCaseSpellEffects(ctx, {
    controller,
    card,
    effectiveCard,
    item,
    gameId,
    spellXValue,
    isRiteOfHarmonyStyleWindow,
    isDivineReckoningStyleChoice,
    isPrisonersDilemmaStyleChoice,
    isSummonsOfSarumanStyle,
  });

  const legacyModalOutcome = tryHandleInstantSorceryLegacyModalResolution(ctx, {
    controller,
    card,
    effectiveCard,
    item,
    targets,
    spellXValue,
    oracleText,
  });

  if (legacyModalOutcome === 'queued') {
    const state = (ctx as any).state;
    state.stack = state.stack || [];
    state.stack.push(item);
    return true;
  }

  const legacySelectedModalApplied = legacyModalOutcome === 'applied';

  const uncategorizedSpellFallbackApplied = tryApplyInstantSorceryUncategorizedSpellFallback(ctx, {
    oracleIrSpellHandled,
    spellSpec,
    skipLegacySpellCategorization: skipLegacySpellCategorization || legacySelectedModalApplied,
    oracleText,
    effectiveCard,
    controller,
    spellXValue,
    item,
    card,
  });

  const graveyardEffectiveOracleText = resolveInstantSorceryGraveyardEffectiveOracleText(item, oracleText);
  // When the Oracle IR fallback already resolved the spell's text (target-only categorize specs such as
  // Pulse of Murasa / Reanimate), the automation must not apply the IR-owned clauses a second time.
  applyInstantSorceryGraveyardZoneChangeAutomation(ctx, {
    oracleIrFallbackApplied: uncategorizedSpellFallbackApplied > 0,
    controller,
    card,
    effectiveCard,
    item,
    targets,
    graveyardEffectiveOracleText,
    executeTriggerEffect,
  });

  if (isNibelheimAflameStyleSweep && targets.length > 0 && !oracleIrSpellHandled) {
    applyInstantSorceryNibelheimAflameEffect(ctx, {
      controller,
      effectiveCard,
      item,
      targets,
      isNibelheimAflameStyleSweep: true,
      hasNibelheimGraveyardRider,
    });
  }

  applyGraveyardPermissionEffectsFromText(
    ctx,
    controller,
    effectiveCard.name || 'spell',
    graveyardEffectiveOracleText,
    item,
  );

  applyInstantSorceryCopyStackSpellRiders(ctx, {
    controller,
    card,
    effectiveCard,
    item,
    oracleText,
    oracleTextLower,
    targets,
    spellXValue,
    uncategorizedSpellFallbackApplied,
    oracleIrSpellHandled,
  });

  // CR 608.2m: an Effect Program started by the IR fallback is still waiting on a choice for this spell.
  // Keep the spell on the stack (flagged like IR-primary deferral) so it finalizes once the queue empties,
  // instead of moving it to the graveyard now and leaving the re-pushed item stranded.
  if (uncategorizedSpellFallbackApplied > 0 && deferSpellWhileEffectProgramChoicePending(ctx, item)) {
    resyncPreparedExileCopiesWithControllers((ctx as any).state);
    return true;
  }

  const legacyBodyResult = legacySelectedModalApplied
    ? { shouldEarlyReturn: false }
    : tryApplyInstantSorceryLegacyBodyHandlers(
      ctx,
      {
        controller,
        card,
        effectiveCard,
        item,
        targets,
        spellXValue,
        oracleText,
        oracleTextLower,
        uncategorizedSpellFallbackApplied,
      },
      preface,
    );
  if (legacyBodyResult.shouldEarlyReturn) {
    resyncPreparedExileCopiesWithControllers((ctx as any).state);
    return true;
  }

  if (finalizeResolvedInstantOrSorceryResolution(ctx, {
    controller,
    card,
    effectiveCard,
    item,
    oracleText,
    oracleTextLower,
  })) {
    bumpSeq?.();
    return true;
  }

  resyncPreparedExileCopiesWithControllers((ctx as any).state);
  return false;
}
