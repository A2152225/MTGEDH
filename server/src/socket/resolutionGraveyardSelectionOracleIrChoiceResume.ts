/**
 * socket/resolutionGraveyardSelectionOracleIrChoiceResume.ts
 *
 * Oracle-IR choice-step early-return for GRAVEYARD_SELECTION prompts that were
 * queued from move_zone (graveyard-origin) instead of LIBRARY_SEARCH.
 * Mirrors the oracleIrChoiceStepJson early path in playerChoiceResponseHandlers.
 */

import type { Server } from 'socket.io';
import {
  maybeApplyOracleIrChoiceStepFromResolution,
  maybeResumeOracleIRStepsAfterResolution,
  syncAllOracleIRPlayerZonesAfterResolution,
} from '../state/modules/oracleIrServerZoneSync.js';
import type { ResolutionStep, ResolutionStepResponse } from '../state/resolution/index.js';
import { debug } from '../utils/debug.js';
import { broadcastGame } from './util.js';
import { tryHandleActionLikeBatchChoice } from './resolution-handlers/actionLikeBatchChoiceHandlers.js';

/**
 * @returns true when oracleIrChoiceStepJson was present and IR consumed the response
 * (caller must not run legacy graveyard move logic).
 */
export async function tryHandleGraveyardSelectionOracleIrChoiceResume(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const stepData = step as any;
  if (await tryHandleActionLikeBatchChoice(io, game, gameId, step, response)) {
    return true;
  }
  if (!String(stepData?.oracleIrChoiceStepJson || '').trim()) {
    return false;
  }

  const ctx = ((game as any).ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;

  if (response.cancelled) {
    debug(2, `[Resolution] GRAVEYARD_SELECTION oracle-IR choice cancelled for ${String(step.sourceName || '')}`);
    if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
    broadcastGame(io, game, gameId);
    return true;
  }

  const resumed = maybeApplyOracleIrChoiceStepFromResolution(ctx, step, response);
  if (resumed === null) {
    return false;
  }

  // "It gets +2/+0" / "exile that player's graveyard" follow the creature that just entered.
  const movedPermanentIds = (Array.isArray(resumed.lastMovedBattlefieldPermanentIds)
    ? resumed.lastMovedBattlefieldPermanentIds
    : []
  ).map((id) => String(id || '').trim()).filter(Boolean);
  if (movedPermanentIds.length > 0) {
    (step as any).oracleIrAntecedentCardIds = movedPermanentIds;
  }

  maybeResumeOracleIRStepsAfterResolution(ctx, step);
  game.state = ctx.state;
  syncAllOracleIRPlayerZonesAfterResolution(ctx);
  if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
  broadcastGame(io, game, gameId);
  return true;
}
