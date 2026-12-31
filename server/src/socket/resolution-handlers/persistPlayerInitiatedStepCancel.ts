/**
 * socket/resolution-handlers/persistPlayerInitiatedStepCancel.ts
 *
 * Persists a cancelled player-started step (cast-time Choose X, Replicate count, planeswalker
 * +X/-X, cast-time spell target selection, a spell's additional cost after its targets were locked)
 * as a playerInitiatedStepCancel event so that reload /
 * replay does not re-queue the step from the earlier castSpellContinuation event.
 * The event is applied by applyEventPlayerInitiatedCancelEvents.ts.
 *
 * Public entry symbols: isSpellCastTargetSelectionStep, isSpellCastCostPromptStep, isTargetsFirstSpellCostStep, isPersistablePlayerInitiatedCancelStep,
 * persistPlayerInitiatedStepCancel. Must not import resolution.ts.
 */

import { ResolutionStepType, type ResolutionStep } from "../../state/resolution/index.js";
import { appendGameEvent } from "../util.js";
import { debugWarn } from "../../utils/debug.js";
import { isCancellablePlayerInitiatedXStep } from "./cancellablePlayerInitiatedXSteps.js";

export const PLAYER_INITIATED_STEP_CANCEL_EVENT = 'playerInitiatedStepCancel';

export function isSpellCastTargetSelectionStep(step: ResolutionStep | null | undefined): boolean {
  const s = step as any;
  if (!s || s.type !== ResolutionStepType.TARGET_SELECTION) return false;
  if (!String(s?.spellCastContext?.effectId || '').trim()) return false;
  return s.battlefieldAbilityTargetSelection !== true && s.wardPayment !== true && s.keywordBlight !== true;
}

/** A spell's additional-cost step queued after its targets were locked (CR 601.2c); nothing is paid yet. */
/** A cast-time cost prompt: ADDITIONAL_COST_PAYMENT, an "or pay" choice, or the cast's blight counter step. */
export function isSpellCastCostPromptStep(step: ResolutionStep | null | undefined): boolean {
  const s = step as any;
  return s?.type === ResolutionStepType.ADDITIONAL_COST_PAYMENT
    || s?.type === ResolutionStepType.SQUAD_COST_PAYMENT
    || s?.spellAdditionalCostOrPayChoice === true
    || s?.spellAnyNumberSacrificeCost === true
    || s?.spellAdditionalCostBlightOrPay === true
    || (s?.keywordBlight === true && s?.keywordBlightStage === 'cast_additional_cost');
}

export function isTargetsFirstSpellCostStep(step: ResolutionStep | null | undefined): boolean {
  return isSpellCastCostPromptStep(step) && (step as any)?.spellCostsAfterTargets === true;
}

/**
 * A spell's additional-cost prompt that may be cancelled before anything is paid: after its targets
 * were locked (spellCostsAfterTargets), or on the no-target cast path (spellCostBeforePayment,
 * stamped by noTargetSpellCostCancelStamp.ts).
 */
export function isCancellableSpellCostStep(step: ResolutionStep | null | undefined): boolean {
  return isTargetsFirstSpellCostStep(step)
    || (isSpellCastCostPromptStep(step) && (step as any)?.spellCostBeforePayment === true);
}

export function isPersistablePlayerInitiatedCancelStep(step: ResolutionStep | null | undefined): boolean {
  return isCancellablePlayerInitiatedXStep(step) || isSpellCastTargetSelectionStep(step) || isCancellableSpellCostStep(step);
}

export function persistPlayerInitiatedStepCancel(
  game: any,
  gameId: string,
  step: ResolutionStep,
  playerId: string,
  additionalCancelledStepIds: string[] = [],
): void {
  if (!game || !gameId || !isPersistablePlayerInitiatedCancelStep(step)) return;
  const s = step as any;
  const stepId = String(s.id || '').trim();
  const cancelledStepIds = [stepId, ...additionalCancelledStepIds.map((id) => String(id || '').trim())].filter(Boolean);
  const costStep = isCancellableSpellCostStep(step);
  const effectId = String(s?.spellCastContext?.effectId || s?.effectId || (costStep ? s?.sourceId : '') || '').trim();
  const spellCardId = String(s?.spellCardId || s?.spellCastContext?.cardId || (costStep ? s?.cardId : '') || '').trim();
  try {
    appendGameEvent(game, gameId, PLAYER_INITIATED_STEP_CANCEL_EVENT, {
      playerId,
      stepId,
      cancelledStepIds,
      stepType: s.type,
      ...(effectId ? { effectId } : {}),
      ...(spellCardId ? { spellCardId } : {}),
      ...(s.planeswalkerLoyaltyX === true ? { planeswalkerLoyaltyX: true } : {}),
      sourceId: s.sourceId,
      sourceName: s.sourceName,
    });
  } catch (err) {
    debugWarn(1, '[Resolution] persist playerInitiatedStepCancel failed:', err);
  }
}
