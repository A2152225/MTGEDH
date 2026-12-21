/**
 * socket/resolutionOpponentMayCastFromHandHandlers.ts
 *
 * GRAVEYARD_SELECTION branch for opponent_may_cast_from_hand_copy_or_draw (Troi):
 * opponent may free-cast from hand; decline → controller draws; cast → copy for controller.
 * Public: tryHandleOpponentMayCastFromHandCopyOrDraw
 */

import type { Server } from 'socket.io';
import type { PlayerID } from '../../../shared/src/index.js';
import { buildOracleIRExecutionContext } from '../../../rules-engine/src/oracleIRExecutor.js';
import type { OracleEffectStep } from '../../../rules-engine/src/oracleIR.js';
import { applyOracleIRStepsOnServer } from '../state/modules/oracleIrServerZoneSync.js';
import { drawCards } from '../state/modules/zones-handlers/zonesDrawCards.js';
import type { ResolutionStep, ResolutionStepResponse } from '../state/resolution/index.js';
import { debug, debugWarn } from '../utils/debug.js';
import { requestCastSpellForSocket } from './game-actions.js';
import { broadcastGame, emitToPlayer } from './util.js';

function normalizeSelectionIds(raw: unknown): string[] {
  if (raw == null) return [];
  if (typeof raw === 'string') return raw.trim() ? [raw.trim()] : [];
  if (Array.isArray(raw)) {
    return raw.flatMap((entry) => normalizeSelectionIds(entry));
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    // Client graveyard/hand selection modal submits selections: { selectedCardIds: [...] }.
    for (const key of ['selectedCardIds', 'selectedIds', 'cardIds', 'ids', 'selections', 'selected']) {
      if (key in obj) return normalizeSelectionIds(obj[key]);
    }
    if ('id' in obj) return normalizeSelectionIds(obj.id);
    if ('cardId' in obj) return normalizeSelectionIds(obj.cardId);
  }
  return [];
}

function readSelectedIds(response: ResolutionStepResponse): string[] {
  const fromSelections = normalizeSelectionIds(response.selections);
  if (fromSelections.length > 0) return fromSelections;
  const top = response as any;
  for (const key of ['selectedCardIds', 'selectedIds', 'cardIds']) {
    const ids = normalizeSelectionIds(top?.[key]);
    if (ids.length > 0) return ids;
  }
  return [];
}

function applyControllerDraw(game: any, gameId: string, controllerId: string, count: number, sourceName: string): void {
  const ctx = ((game as any).ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;
  const drawn = drawCards(ctx, controllerId as PlayerID, Math.max(1, count));
  game.state = ctx.state;
  debug(2, `[opponentMayCastFromHand] ${sourceName}: ${controllerId} drew ${drawn?.length || count} (declined free cast)`);
}

function stashPendingCopyAfterCast(
  game: any,
  payload: {
    controllerId: string;
    casterId: string;
    cardId: string;
    sourceName: string;
    sourceId?: string;
    allowNewTargets: boolean;
  },
): void {
  const state = (game.state as any) || {};
  state.pendingOpponentMayCastCopy = {
    controllerId: payload.controllerId,
    casterId: payload.casterId,
    cardId: payload.cardId,
    sourceName: payload.sourceName,
    sourceId: payload.sourceId,
    allowNewTargets: payload.allowNewTargets,
  };
  (game as any).pendingOpponentMayCastCopy = state.pendingOpponentMayCastCopy;
}

/**
 * After a free cast from the Troi prompt lands on the stack, push a copy for the
 * ability controller (and optional retarget). Call from cast persist-on-cast.
 */
export function maybeApplyPendingOpponentMayCastCopy(
  gameId: string,
  game: any,
  casterId: string,
  spellCardId: string,
  stackItemId?: string,
): boolean {
  const state = (game.state as any) || {};
  const pending = state.pendingOpponentMayCastCopy || (game as any).pendingOpponentMayCastCopy;
  if (!pending || typeof pending !== 'object') return false;
  if (String(pending.casterId || '') !== String(casterId || '')) return false;
  if (String(pending.cardId || '') !== String(spellCardId || '')) return false;

  const controllerId = String(pending.controllerId || '').trim();
  const sourceName = String(pending.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(pending.sourceId || '').trim() || undefined;
  if (!controllerId) return false;

  let targetSpellId = String(stackItemId || '').trim();
  if (!targetSpellId) {
    const stack: any[] = Array.isArray(state.stack) ? state.stack : [];
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const item = stack[i];
      if (!item || String(item.controller || '') !== String(casterId)) continue;
      if (String(item?.card?.id || '') === String(spellCardId)) {
        targetSpellId = String(item.id || '').trim();
        break;
      }
    }
  }
  // Targeted casts may still be choosing targets — keep pending until the spell lands.
  if (!targetSpellId) return false;

  delete state.pendingOpponentMayCastCopy;
  delete (game as any).pendingOpponentMayCastCopy;

  const copyStep: OracleEffectStep = {
    kind: 'copy_spell',
    subject: 'target_spell',
    target: { kind: 'raw', text: 'that spell' },
    who: { kind: 'you' },
    allowNewTargets: pending.allowNewTargets !== false,
    raw: 'you copy that spell. You may choose new targets for the copy',
  } as OracleEffectStep;

  const ctx = ((game as any).ctx || game) as any;
  ctx.gameId = gameId;
  ctx.state = game.state;
  const irCtx = buildOracleIRExecutionContext({
    controllerId,
    sourceId,
    sourceName,
    sourceObjectType: 'ability',
    targetSpellId,
    selectorContext: { targetSpellId, chosenObjectIds: [targetSpellId] },
  });
  applyOracleIRStepsOnServer(ctx, game.state, [copyStep], irCtx, { allowOptional: true }, {
    controller: controllerId as PlayerID,
    sourceItem: { id: sourceId, source: sourceId },
  });
  game.state = ctx.state;
  debug(2, `[opponentMayCastFromHand] ${sourceName}: copied ${targetSpellId} for ${controllerId}`);
  return true;
}

export async function tryHandleOpponentMayCastFromHandCopyOrDraw(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const stepData = step as any;
  if (stepData?.opponentMayCastFromHandCopyOrDraw !== true) return false;

  const controllerId = String(stepData.opponentMayCastControllerId || stepData.oracleIrControllerId || '').trim();
  const opponentId = String(stepData.opponentMayCastOpponentId || step.playerId || response.playerId || '').trim();
  const sourceName = String(stepData.opponentMayCastSourceName || step.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(stepData.opponentMayCastSourceId || step.sourceId || '').trim() || undefined;
  const drawCount = Math.max(1, Math.floor(Number(stepData.opponentMayCastDrawIfDeclined) || 1));
  const allowNewTargets = stepData.opponentMayCastAllowNewTargets !== false;
  const withoutPaying = stepData.opponentMayCastWithoutPaying !== false;
  const selectedIds = response.cancelled ? [] : readSelectedIds(response);

  if (!controllerId) {
    debugWarn(1, `[opponentMayCastFromHand] ${sourceName}: missing controller id`);
    return true;
  }

  if (selectedIds.length === 0) {
    applyControllerDraw(game, gameId, controllerId, drawCount, sourceName);
    if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
    broadcastGame(io, game, gameId);
    return true;
  }

  const cardId = selectedIds[0]!;
  const hand: any[] = Array.isArray(game.state?.zones?.[opponentId]?.hand)
    ? game.state.zones[opponentId].hand
    : [];
  const card = hand.find((entry: any) => entry && String(entry.id) === cardId);
  if (!card) {
    emitToPlayer(io, opponentId as any, 'error', {
      code: 'CARD_NOT_IN_HAND',
      message: 'Selected card not found in hand',
    });
    return true;
  }

  stashPendingCopyAfterCast(game, {
    controllerId,
    casterId: opponentId,
    cardId,
    sourceName,
    sourceId,
    allowNewTargets,
  });

  const fakeSocket: any = {
    data: { playerId: opponentId, spectator: false },
    emit: (event: string, payload: unknown) => {
      emitToPlayer(io, opponentId as any, event as any, payload);
    },
  };

  await requestCastSpellForSocket(
    io,
    fakeSocket,
    { gameId, cardId, fromZone: 'hand' },
    {
      skipPriorityCheck: true,
      forcedAlternateCostId: withoutPaying ? 'free' : undefined,
      castWithoutPayingManaCost: withoutPaying,
      ignoreTimingRestrictions: true,
    },
  );

  // No-target spells land immediately; apply copy now if pending still present.
  maybeApplyPendingOpponentMayCastCopy(gameId, game, opponentId, cardId);

  if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
  broadcastGame(io, game, gameId);
  return true;
}
