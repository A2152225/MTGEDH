/**
 * Origin parent: targetSelectionResponseHandlers.ts / resolutionGraveyardSelectionOracleIrChoiceResume.ts
 * Cluster: collect APNAP answers for action-like residual batches, then resume IR once.
 * Public: tryHandleActionLikeBatchChoice
 */

import type { Server } from 'socket.io';
import { appendEvent } from '../../db/index.js';
import {
  maybeApplyOracleIrChoiceStepFromResolution,
  maybeResumeOracleIRStepsAfterResolution,
} from '../../state/modules/oracleIrServerZoneSync.js';
import {
  actionLikeBatchComplete,
  clearActionLikeBatch,
  combinedActionLikeBatchIds,
  getActionLikeBatch,
  recordActionLikeBatchChoice,
} from '../../state/modules/oracleIrActionLikeBatch.js';
import type { ResolutionStep, ResolutionStepResponse } from '../../state/resolution/index.js';
import { debugWarn } from '../../utils/debug.js';
import { broadcastGame } from '../util.js';

function selectionIdsFrom(response: ResolutionStepResponse): string[] {
  const raw = (response as any)?.selections;
  if (Array.isArray(raw)) return raw.map((id) => String(id || '').trim()).filter(Boolean);
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
  return [];
}

export async function tryHandleActionLikeBatchChoice(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const batchId = String((step as any)?.oracleIrActionLikeBatchId || '').trim();
  if (!batchId) return false;

  const ctx = ((game as any).ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;
  const playerId = String(response.playerId || (step as any).playerId || '').trim();
  const chosenIds = response.cancelled ? [] : selectionIdsFrom(response);
  recordActionLikeBatchChoice(game.state, batchId, playerId, chosenIds);

  try {
    appendEvent(gameId, Number((game as any).seq?.value ?? (game as any).seq ?? 0), 'oracleIrActionLikeBatchChoiceResolve', {
      playerId,
      batchId,
      chosenIds,
      resolvedStepId: String(step.id || '').trim(),
      resolvedStepType: String(step.type || '').trim(),
    });
    if (typeof game.bumpSeq === 'function') game.bumpSeq();
  } catch (err) {
    debugWarn(1, '[Resolution] Failed to persist oracleIrActionLikeBatchChoiceResolve:', err);
  }

  const batch = getActionLikeBatch(game.state, batchId);
  if (!actionLikeBatchComplete(batch)) {
    broadcastGame(io, game, gameId);
    return true;
  }

  const combined = combinedActionLikeBatchIds(batch);
  const resumeStep = {
    ...(step as any),
    minSelections: 0,
    oracleIrChoiceStepJson: batch?.choiceStepJson || (step as any).oracleIrChoiceStepJson,
    oracleIrResumeStepsJson: batch?.resumeStepsJson || (step as any).oracleIrResumeStepsJson,
    oracleIrControllerId: batch?.controllerId || (step as any).oracleIrControllerId,
    oracleIrSourceId: batch?.sourceId || (step as any).oracleIrSourceId,
    oracleIrSourceName: batch?.sourceName || (step as any).oracleIrSourceName,
  };
  // Clear before resume: the next Hypergenesis round reuses this batch id.
  clearActionLikeBatch(game.state, batchId);
  const resumed = maybeApplyOracleIrChoiceStepFromResolution(ctx, resumeStep, {
    ...response,
    selections: combined,
    cancelled: false,
  } as any);
  if (resumed) {
    maybeResumeOracleIRStepsAfterResolution(ctx, {
      ...resumeStep,
      oracleIrLastMovedCardsJson: JSON.stringify(resumed.lastMovedCards || []),
    });
  } else if (combined.length === 0) {
    maybeResumeOracleIRStepsAfterResolution(ctx, {
      ...resumeStep,
      oracleIrLastMovedCardsJson: JSON.stringify([]),
    });
  }
  game.state = ctx.state;
  if (typeof game.bumpSeq === 'function') game.bumpSeq();
  broadcastGame(io, game, gameId);
  void resumed;
  return true;
}
