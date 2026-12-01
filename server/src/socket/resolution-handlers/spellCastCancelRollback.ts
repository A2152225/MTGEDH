/**
 * socket/resolution-handlers/spellCastCancelRollback.ts
 *
 * A spell cast abandoned after its additional cost was paid (CR 601.2 / 728): undo the recorded
 * cost payment (state/modules/spellCastAdditionalCostRollback.ts), persist it for replay, and drop
 * the per-cast card flags (locked targets, deferred sacrifice choice, or-pay choice, tax).
 * - rollbackSpellCastAdditionalCosts: cancelling the mana payment; returns the cardUpdates the
 *   cancel event should carry (the caller clears additionalCostPaid itself).
 * - abandonSpellCastAdditionalCosts: the cast failed on its way to the stack (timing lost, the
 *   stack push did not happen); also clears and persists additionalCostPaid / additionalCostMethod and the kicked flags.
 * - abandonSpellCastAdditionalCostsIfNotCast: after a cast restart, when the spell is neither on
 *   the stack nor waiting on another prompt (e.g. not enough mana after kicker's "return a creature").
 * Public entry symbols: rollbackSpellCastAdditionalCosts, abandonSpellCastAdditionalCosts,
 * abandonSpellCastAdditionalCostsIfNotCast.
 */

import type { Server } from "socket.io";
import { ResolutionQueueManager } from "../../state/resolution/index.js";
import {
  SPELL_CAST_TRANSIENT_CARD_KEYS,
  applyAdditionalCostRollback,
  readAdditionalCostRollback,
} from "../../state/modules/spellCastAdditionalCostRollback.js";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import { getPlayerName } from "../util.js";

export function rollbackSpellCastAdditionalCosts(
  io: Server | null,
  game: any,
  gameId: string,
  playerId: string,
  spellCard: any,
): Record<string, null> {
  const cardUpdates: Record<string, null> = {};
  if (!spellCard || typeof spellCard !== 'object') return cardUpdates;
  const record = spellCard.additionalCostPaid === true ? readAdditionalCostRollback(spellCard) : null;
  if (record) {
    const restored = applyAdditionalCostRollback(game.state, playerId, record);
    if (gameId) {
      appendCastSpellContinuationEvent(gameId, game, {
        playerId,
        cardId: String(spellCard.id || ''),
        additionalCostRollback: record,
      });
    }
    if (io && gameId && restored.length > 0) {
      io.to(gameId).emit('chat', {
        id: `m_${Date.now()}_rollback`,
        gameId,
        from: 'system',
        message: `${getPlayerName(game, playerId)} cancelled ${String(spellCard.name || 'the spell')}: ${restored.join(', ')}.`,
        ts: Date.now(),
      });
    }
  }
  for (const key of SPELL_CAST_TRANSIENT_CARD_KEYS) {
    if (spellCard[key] === undefined) continue;
    delete spellCard[key];
    cardUpdates[key] = null;
  }
  return cardUpdates;
}

export function abandonSpellCastAdditionalCosts(
  io: Server | null,
  game: any,
  gameId: string,
  playerId: string,
  spellCard: any,
): void {
  if (!spellCard || typeof spellCard !== 'object') return;
  if (spellCard.additionalCostPaid !== true) {
    if (!readAdditionalCostRollback(spellCard)) return;
    spellCard.additionalCostPaid = true; // a recorded payment is undone even if the flag was not stamped
  }
  const cardUpdates: Record<string, null> = rollbackSpellCastAdditionalCosts(io, game, gameId, playerId, spellCard);
  for (const key of ['additionalCostPaid', 'additionalCostMethod', 'wasKicked', 'castWithKicker']) {
    if (spellCard[key] === undefined) continue;
    delete spellCard[key];
    cardUpdates[key] = null;
  }
  if (gameId && Object.keys(cardUpdates).length > 0) {
    appendCastSpellContinuationEvent(gameId, game, { playerId, cardId: String(spellCard.id || ''), cardUpdates });
  }
}

function spellCastStillInProgress(game: any, gameId: string, playerId: string, cardId: string): boolean {
  const stack: any[] = Array.isArray(game?.state?.stack) ? game.state.stack : [];
  if (stack.some((item: any) => String(item?.card?.id || item?.cardId || '') === cardId)) return true;
  const pending = Object.values((game?.state as any)?.pendingSpellCasts || {}) as any[];
  if (pending.some((cast: any) => String(cast?.cardId || '') === cardId)) return true;
  return ResolutionQueueManager.getStepsForPlayer(gameId, playerId as any).some((step: any) =>
    String(step?.cardId || step?.castSpellFromHandArgs?.cardId || step?.spellCastContext?.cardId || '') === cardId);
}

export function abandonSpellCastAdditionalCostsIfNotCast(
  io: Server | null,
  game: any,
  gameId: string,
  playerId: string,
  spellCard: any,
): void {
  const cardId = String(spellCard?.id || '');
  if (!cardId || !readAdditionalCostRollback(spellCard)) return;
  if (spellCastStillInProgress(game, gameId, playerId, cardId)) return;
  abandonSpellCastAdditionalCosts(io, game, gameId, playerId, spellCard);
}
