// server/src/state/modules/apply-event-handlers/applyEventCastSpellContinuation.ts
// Extracted from applyEventStackPromptEvents.ts (case "castSpellContinuation"), which was over 40KB.
//
// Replays one step of a spell cast in progress: re-queues the cast's persisted prompts (with their
// pending cast), or applies what a cost payment did: life paid, cards moved from hand, card flag
// updates, an additional-cost rollback, deferred / immediate sacrifices, counters removed for the
// cost, and cards revealed for the cost.
// Public entry: applyCastSpellContinuationEvent(ctx, e).
import type { GameContext } from "../../context";
import type { GameEvent } from "../../types";
import { updateCounters } from "../counters_tokens";
import {
  normalizeReplayEffectProgramMetadata,
  clearReplayQueuedStepById,
  applyRecordedLifePayment,
} from "../applyEventReplayZoneCommanderManaHelpers.js";
import {
  applyReplayHandCardMove,
  applyReplayCardUpdatesInHand,
  applyReplaySacrificedPermanent,
} from "../applyEventReplayCardMoveLibraryHelpers.js";
import { debugWarn } from "../../../utils/debug.js";
import { ResolutionQueueManager } from "../../resolution/index.js";
import { applyAdditionalCostRollback } from "../spellCastAdditionalCostRollback.js";

export function applyCastSpellContinuationEvent(ctx: GameContext, e: GameEvent): void {
  const playerId = String((e as any).playerId || '').trim();
  const cardId = String((e as any).cardId || '').trim();

  try {
    const replayGameId = String((ctx as any).gameId || '').trim();
    clearReplayQueuedStepById(replayGameId, String((e as any).resolvedStepId || '').trim());

    const rawQueuedStep = (e as any).queuedResolutionStep;
    const rawQueuedSteps = Array.isArray((e as any).queuedResolutionSteps)
      ? ((e as any).queuedResolutionSteps as any[]).filter((step) => step && typeof step === 'object' && !Array.isArray(step))
      : [];
    const pendingSpellCast = (e as any).pendingSpellCast;
    const pendingEffectId = String((e as any).effectId || (pendingSpellCast as any)?.effectId || '').trim();
    const queuedStepsToReplayRaw = rawQueuedSteps.length > 0
      ? rawQueuedSteps
      : (rawQueuedStep && typeof rawQueuedStep === 'object' && !Array.isArray(rawQueuedStep) ? [rawQueuedStep] : []);
    const effectProgramMetadata = normalizeReplayEffectProgramMetadata((e as any).effectProgram);
    const queuedStepsToReplay = queuedStepsToReplayRaw.map((queuedStep) => (
      effectProgramMetadata
        ? {
            ...(queuedStep as any),
            effectProgramPrompt: true,
            ...effectProgramMetadata,
          }
        : queuedStep
    ));
    const hasQueuedStepsToReplay = replayGameId
      && queuedStepsToReplay.length > 0
      && queuedStepsToReplay.every((step: any) => String(step?.type || '').trim().length > 0);
    if (hasQueuedStepsToReplay) {
      if (pendingEffectId && pendingSpellCast && typeof pendingSpellCast === 'object' && !Array.isArray(pendingSpellCast)) {
        const stateAny = ctx.state as any;
        stateAny.pendingSpellCasts = stateAny.pendingSpellCasts || {};
        stateAny.pendingSpellCasts[pendingEffectId] = { ...(pendingSpellCast as any) };
      }

      const queue = ResolutionQueueManager.getQueue(replayGameId) as any;
      for (const queuedStep of queuedStepsToReplay) {
        const queuedStepType = String((queuedStep as any)?.type || '').trim();
        const queuedStepId = String((queuedStep as any)?.id || '').trim();
        const alreadyPresent = Boolean(
          (queue?.activeStep && String((queue.activeStep as any)?.id || '') === queuedStepId) ||
          (Array.isArray(queue?.steps) && queue.steps.some((step: any) => String((step as any)?.id || '') === queuedStepId))
        );

        if (!alreadyPresent) {
          ResolutionQueueManager.addStep(replayGameId, {
            ...(queuedStep as any),
            ...(queuedStepId ? { id: queuedStepId } : {}),
            type: queuedStepType as any,
            playerId: String((queuedStep as any).playerId || playerId || '') as any,
            description: String((queuedStep as any).description || ''),
            mandatory: (queuedStep as any).mandatory !== false,
          } as any, { allowDuringReplay: true, skipEmit: true });
        }
      }

      ctx.bumpSeq();
      return;
    }

    if (playerId && (e as any).lifePaid != null) {
      applyRecordedLifePayment(ctx, playerId, (e as any).lifePaid);
    }

    const moveHandCards = Array.isArray((e as any).moveHandCards) ? (e as any).moveHandCards : [];
    for (const moveSpec of moveHandCards) {
      applyReplayHandCardMove(ctx, playerId, moveSpec);
    }

    if (playerId && cardId && (e as any).cardUpdates && typeof (e as any).cardUpdates === 'object') {
      applyReplayCardUpdatesInHand(ctx, playerId, cardId, (e as any).cardUpdates);
    }
    if (playerId && (e as any).additionalCostRollback) applyAdditionalCostRollback(ctx.state, playerId, (e as any).additionalCostRollback);

    const sacrificedPermanentIds = Array.isArray((e as any).sacrificedPermanentIds)
      ? (e as any).sacrificedPermanentIds
      : (Array.isArray((e as any).sacrificedPermanents) ? (e as any).sacrificedPermanents : []);
    // Additional-cost sacrifices are deferred until castSpell commits. Store the
    // selection on the card for the later cast; do not sac here or a cancelled /
    // aborted cast leaves the permanent dead while the spell remains in hand.
    if ((e as any).deferAdditionalCostSacrifice === true && playerId && cardId) {
      const pendingIds = sacrificedPermanentIds.map((id: any) => String(id || '').trim()).filter(Boolean);
      applyReplayCardUpdatesInHand(ctx, playerId, cardId, {
        pendingAdditionalCostSacrificeIds: pendingIds,
        additionalCostPaid: true,
      });
    } else {
      for (const permanentId of sacrificedPermanentIds) {
        applyReplaySacrificedPermanent(ctx, String(permanentId || ''));
      }
    }

    const removedCountersForCost = Array.isArray((e as any).removedCountersForCost) ? (e as any).removedCountersForCost : [];
    for (const entry of removedCountersForCost) {
      const permanentId = String(entry?.permanentId || '').trim();
      const counterType = String(entry?.counterType || '').trim();
      const count = Number(entry?.count || 0);
      if (!permanentId || !counterType || !Number.isFinite(count) || count <= 0) continue;
      updateCounters(ctx as any, permanentId, { [counterType]: -count });
    }

    const revealedCardIdsForCost = Array.isArray((e as any).revealedCardIdsForCost)
      ? (e as any).revealedCardIdsForCost.map((id: any) => String(id || '').trim()).filter(Boolean)
      : [];
    if (playerId && cardId && revealedCardIdsForCost.length > 0) {
      const stateAny = ctx.state as any;
      stateAny.revealedCardIdsForCostBySpell = stateAny.revealedCardIdsForCostBySpell || {};
      stateAny.revealedCardIdsForCostBySpell[cardId] = revealedCardIdsForCost;
    }

    ctx.bumpSeq();
  } catch (err) {
    debugWarn(1, 'applyEvent(castSpellContinuation): failed', err);
  }
}
