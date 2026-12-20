/**
 * Replay APNAP answers for action-like residual prompts (may-put / each-opponent sacrifice).
 * Public: applyActionLikeBatchEvents
 */

import type { GameContext } from '../../context.js';
import { clearReplayQueuedSteps } from '../applyEventReplayZoneCommanderManaHelpers.js';
import { recordActionLikeBatchChoice } from '../oracleIrActionLikeBatch.js';

export function applyActionLikeBatchEvents(ctx: GameContext, e: any): boolean {
  switch (e.type) {
    case 'oracleIrActionLikeBatchChoiceResolve': {
      const batchId = String(e.batchId || '').trim();
      const playerId = String(e.playerId || '').trim();
      const chosenIds = Array.isArray(e.chosenIds)
        ? e.chosenIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
        : [];
      if (batchId && playerId) {
        recordActionLikeBatchChoice((ctx as any).state, batchId, playerId, chosenIds);
      }
      const replayGameId = String((ctx as any).gameId || '').trim();
      const resolvedStepId = String(e.resolvedStepId || '').trim();
      if (replayGameId && resolvedStepId) {
        clearReplayQueuedSteps(replayGameId, (step: any) => String(step?.id || '').trim() === resolvedStepId);
      }
      ctx.bumpSeq();
      return true;
    }
    default:
      return false;
  }
}
