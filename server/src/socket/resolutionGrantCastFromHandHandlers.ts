// server/src/socket/resolutionGrantCastFromHandHandlers.ts
// Handles GRAVEYARD_SELECTION responses for during_resolution hand free-cast prompts
// queued by oracleIrServerGrantCastPermissionFromHandPrompts.ts (Omnispell Adept,
// Lady Octopus, Inspired Inventor, etc.).
// Public: tryHandleGrantCastFromHandWithoutPaying

import type { Server } from 'socket.io';
import type { ResolutionStep, ResolutionStepResponse } from '../state/resolution/index.js';
import { broadcastGame, emitToPlayer } from './util.js';
import { requestCastSpellForSocket } from './game-actions.js';

function readSelectedIds(response: ResolutionStepResponse): string[] {
  const raw = response.selections as any;
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return [raw.trim()];
  }
  return [];
}

export async function tryHandleGrantCastFromHandWithoutPaying(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const stepData = step as any;
  if (stepData?.grantCastFromHandWithoutPaying !== true) return false;

  const casterId = String(step.playerId || response.playerId || stepData.oracleIrControllerId || '').trim();
  const withoutPaying = stepData.grantCastWithoutPaying !== false;
  const selectedIds = response.cancelled ? [] : readSelectedIds(response);

  if (!casterId || selectedIds.length === 0) {
    if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
    broadcastGame(io, game, gameId);
    return true;
  }

  const cardId = selectedIds[0]!;
  const hand: any[] = Array.isArray(game.state?.zones?.[casterId]?.hand)
    ? game.state.zones[casterId].hand
    : [];
  const card = hand.find((entry: any) => entry && String(entry.id) === cardId);
  if (!card) {
    emitToPlayer(io, casterId as any, 'error', {
      code: 'CARD_NOT_IN_HAND',
      message: 'Selected card not found in hand',
    });
    return true;
  }

  const fakeSocket: any = {
    data: { playerId: casterId, spectator: false },
    emit: (event: string, payload: unknown) => {
      emitToPlayer(io, casterId as any, event as any, payload);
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

  if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
  broadcastGame(io, game, gameId);
  return true;
}
