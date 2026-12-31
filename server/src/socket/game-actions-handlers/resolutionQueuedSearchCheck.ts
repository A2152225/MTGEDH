/**
 * socket/game-actions-handlers/resolutionQueuedSearchCheck.ts
 *
 * Whether resolving a spell already queued an Oracle IR library search for it, so the legacy
 * post-resolution tutor scan does not queue the same search a second time.
 *
 * Public entry symbol: resolutionAlreadyQueuedSearch.
 */
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";

export function resolutionAlreadyQueuedSearch(gameId: string, controller: unknown, cardName: string): boolean {
  return (ResolutionQueueManager.getQueue(gameId).steps as any[]).some((step) =>
    step?.type === ResolutionStepType.LIBRARY_SEARCH
    && Boolean(step.oracleIrChoiceStepJson)
    && String(step.playerId) === String(controller)
    && String(step.oracleIrSourceName || step.sourceName || '') === cardName);
}
