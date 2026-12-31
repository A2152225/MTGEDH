/**
 * socket/game-actions-handlers/noTargetSpellCostCancelStamp.ts
 *
 * A no-target spell's additional-cost prompt (discard, sacrifice, "sacrifice any number", reveal,
 * exile from graveyard, "or pay", blight, ...) is queued before anything is paid, just like a
 * targets-first spell's cost prompt after its targets were locked. Stamp those prompts with
 * spellCostBeforePayment so both cancel routes accept them and roll the cast back the same way.
 * Called from persistQueuedSpellCastStepContinuation, which records every such queued prompt, so
 * the stamp is on the persisted copy too and survives replay.
 * Public entry symbol: stampNoTargetSpellCostPrompts.
 */
import { ResolutionQueueManager } from "../../state/resolution/index.js";
import { isSpellCastCostPromptStep } from "../resolution-handlers/persistPlayerInitiatedStepCancel.js";

export function stampNoTargetSpellCostPrompts(gameId: string, payload: Record<string, unknown>): void {
  const pending = payload?.pendingSpellCast as any;
  if (pending?.noTargets !== true) return;
  const copies: any[] = [
    payload.queuedResolutionStep,
    ...(Array.isArray(payload.queuedResolutionSteps) ? (payload.queuedResolutionSteps as any[]) : []),
  ].filter((step) => step && typeof step === 'object');
  if (copies.length === 0) return;
  const queue = ResolutionQueueManager.getQueue(gameId) as any;
  for (const copy of copies) {
    if (!isSpellCastCostPromptStep(copy) || copy.spellCostsAfterTargets === true) continue;
    copy.spellCostBeforePayment = true;
    const live = Array.isArray(queue?.steps) ? queue.steps.find((step: any) => String(step?.id) === String(copy.id)) : undefined;
    if (live) live.spellCostBeforePayment = true;
  }
}
