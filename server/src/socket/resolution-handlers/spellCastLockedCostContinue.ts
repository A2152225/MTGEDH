/**
 * socket/resolution-handlers/spellCastLockedCostContinue.ts
 *
 * Cast-time costs answered outside ADDITIONAL_COST_PAYMENT: the "blight N or pay {X}" choice and
 * the blight counter step. The answer is stamped on the spell card (live, and in a
 * castSpellContinuation for replay) so the cast charges it: an "or pay {X}" tax is added to the
 * total cost (CR 601.2f), blight counters are recorded so a cancelled cast removes them.
 * When the spell's targets were locked first (CR 601.2c, spellTargetsBeforeAdditionalCosts.ts),
 * the cast then restarts with the locked targets and goes on to mana payment (CR 601.2g/h).
 * Public entry symbols: lockedSpellCostStepFields, stampSpellCastCardUpdates, continueLockedSpellCastAfterCost.
 */

import type { Server } from "socket.io";
import { recordAdditionalCostRollback, type AdditionalCostRollbackRecord } from "../../state/modules/spellCastAdditionalCostRollback.js";
import { findSpellSourceCard } from "../game-actions-handlers/spellTargetsBeforeAdditionalCosts.js";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import { restartSpellCastAfterAdditionalCost } from "./spellCastRestartAfterAdditionalCost.js";

type CostAnswer = {
  cardUpdates: Record<string, unknown>;
  rollback?: AdditionalCostRollbackRecord;
  resolvedStepId?: string;
  resolvedStepType?: string;
};

/** A follow-up cost step queued from a locked cost step keeps the lock. */
export function lockedSpellCostStepFields(step: any): Record<string, unknown> {
  return step?.spellCostsAfterTargets === true
    ? { lockedSpellTargets: Array.isArray(step.lockedSpellTargets) ? step.lockedSpellTargets.slice() : [], spellCostsAfterTargets: true }
    : {};
}

export function stampSpellCastCardUpdates(args: CostAnswer & { game: any; gameId: string; playerId: string; pendingCast: any }): any {
  const { game, gameId, playerId, pendingCast } = args;
  const cardId = String(pendingCast?.cardId || '');
  const card = cardId ? findSpellSourceCard(game, playerId, cardId, String(pendingCast?.fromZone || 'hand')) : undefined;
  if (!card) return undefined;
  Object.assign(card, args.cardUpdates);
  if (args.rollback) recordAdditionalCostRollback(card, args.rollback);
  appendCastSpellContinuationEvent(gameId, game, {
    playerId,
    cardId,
    ...(args.resolvedStepId ? { resolvedStepId: args.resolvedStepId, resolvedStepType: args.resolvedStepType } : {}),
    cardUpdates: { ...args.cardUpdates, ...(args.rollback ? { additionalCostRollback: card.additionalCostRollback } : {}) },
  });
  return card;
}

/** Locked cast: record the answer, then restart the cast so it goes on to mana. False when no cast is pending. */
export async function continueLockedSpellCastAfterCost(args: CostAnswer & {
  io: Server;
  game: any;
  gameId: string;
  playerId: string;
  effectId: string;
}): Promise<boolean> {
  const pendingCast = (args.game.state as any)?.pendingSpellCasts?.[args.effectId];
  if (!pendingCast) return false;
  if (!stampSpellCastCardUpdates({ ...args, pendingCast })) return false;
  delete (args.game.state as any).pendingSpellCasts[args.effectId];
  await restartSpellCastAfterAdditionalCost(
    args.io, args.gameId, args.playerId, String(pendingCast.cardId), String(pendingCast.fromZone || 'hand'), undefined, pendingCast,
  );
  return true;
}
