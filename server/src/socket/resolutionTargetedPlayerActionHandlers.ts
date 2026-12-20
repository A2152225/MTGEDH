/**
 * socket/resolutionTargetedPlayerActionHandlers.ts
 *
 * Resume targeted_player_action IR steps from GRAVEYARD_SELECTION / TARGET_SELECTION / OPTION_CHOICE.
 * Public: tryHandleTargetedPlayerActionChoice
 */

import type { Server } from 'socket.io';
import {
  maybeApplyOracleIrChoiceStepFromResolution,
  maybeResumeOracleIRStepsAfterResolution,
  syncAllOracleIRPlayerZonesAfterResolution,
} from '../state/modules/oracleIrServerZoneSync.js';
import type { ResolutionStep, ResolutionStepResponse } from '../state/resolution/index.js';
import { broadcastGame } from './util.js';

function selectionIds(response: ResolutionStepResponse): string[] {
  const raw = response.selections;
  if (Array.isArray(raw)) {
    return raw.map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (entry && typeof entry === 'object' && 'id' in (entry as any)) return String((entry as any).id || '').trim();
      return String(entry || '').trim();
    }).filter(Boolean);
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') return [String(raw)];
  if (raw && typeof raw === 'object' && 'id' in (raw as object)) {
    const id = String((raw as { id?: unknown }).id || '').trim();
    return id ? [id] : [];
  }
  return [];
}

export async function tryHandleTargetedPlayerActionChoice(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const stepData = step as any;
  if (!String(stepData?.oracleIrTargetedPlayerAction || '').trim()) return false;
  if (!String(stepData?.oracleIrChoiceStepJson || '').trim()) return false;

  const ctx = ((game as any).ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;

  const ids = selectionIds(response);
  const declined = response.cancelled === true || ids.map((id) => id.toLowerCase()).includes('no');
  const accepted = ids.map((id) => id.toLowerCase()).includes('yes');
  const action = String(stepData.oracleIrTargetedPlayerAction || '');
  const synthetic = {
    ...response,
    cancelled: false,
    selections: declined ? ['no'] : (accepted ? ['yes'] : ids),
  };

  if (action === 'guess_in_hand') {
    (stepData as any).oracleIrGuess = declined ? 'no' : 'yes';
  }

  const resumed = maybeApplyOracleIrChoiceStepFromResolution(ctx, {
    ...stepData,
    selectorGuess: action === 'guess_in_hand' ? (declined ? 'no' : 'yes') : undefined,
  }, synthetic as any);

  if (resumed === null && !declined && !accepted && ids.length === 0) return false;

  maybeResumeOracleIRStepsAfterResolution(ctx, step);
  game.state = ctx.state;
  syncAllOracleIRPlayerZonesAfterResolution(ctx);
  if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
  broadcastGame(io, game, gameId);
  return true;
}
