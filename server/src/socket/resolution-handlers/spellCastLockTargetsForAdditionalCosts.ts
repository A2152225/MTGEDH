/**
 * socket/resolution-handlers/spellCastLockTargetsForAdditionalCosts.ts
 *
 * CR 601.2c then 601.2h: the spell's targets have been chosen, and its additional cost
 * (sacrifice, discard, reveal, remove counters, tap untapped creatures, pay life) is still unpaid.
 * Lock the targets on the card, then restart the cast. The restart queues the additional-cost step
 * (choices exclude the locked targets) instead of another target step; see
 * game-actions-handlers/spellTargetsBeforeAdditionalCosts.ts.
 * Choices made before the targets (the Gift promise, announced at CR 601.2b) ride along on the card, so the
 * restart doesn't ask them again (a re-asked gift used to clear the lock and loop gift -> targets).
 * Public entry symbols: shouldLockSpellTargetsBeforeAdditionalCosts, lockSpellTargetsAndPayAdditionalCosts.
 */

import type { Server } from "socket.io";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import {
  clearLockedSpellTargets,
  findSpellSourceCard,
} from "../game-actions-handlers/spellTargetsBeforeAdditionalCosts.js";
import { giftChoiceCardUpdates, restartSpellCastAfterAdditionalCost } from "./spellCastRestartAfterAdditionalCost.js";

export function shouldLockSpellTargetsBeforeAdditionalCosts(pendingCast: any): boolean {
  return pendingCast?.additionalCostsAfterTargets === true && pendingCast?.additionalCostPaid !== true;
}

export async function lockSpellTargetsAndPayAdditionalCosts(args: {
  io: Server;
  game: any;
  gameId: string;
  playerId: string;
  effectId: string;
  pendingCast: any;
  finalTargets: readonly string[];
  resolvedStepId: string;
}): Promise<boolean> {
  const { io, game, gameId, playerId, effectId, pendingCast } = args;
  const cardId = String(pendingCast?.cardId || '');
  const fromZone = String(pendingCast?.fromZone || 'hand');
  const card = findSpellSourceCard(game, playerId, cardId, fromZone);
  if (!card) return false;
  const lockedTargets = args.finalTargets.map((id) => String(id));
  card.lockedSpellTargets = lockedTargets.slice();
  const giftUpdates = giftChoiceCardUpdates(pendingCast);
  for (const [key, value] of Object.entries(giftUpdates)) {
    if (value === null) delete card[key];
    else card[key] = value;
  }
  appendCastSpellContinuationEvent(gameId, game, {
    playerId,
    cardId,
    resolvedStepId: args.resolvedStepId,
    cardUpdates: { lockedSpellTargets: lockedTargets.slice(), ...giftUpdates },
  });
  delete (game.state as any).pendingSpellCasts[effectId];
  await restartSpellCastAfterAdditionalCost(io, gameId, playerId, cardId, fromZone, undefined, pendingCast);
  // The restart could not continue (cost can't be paid, cast no longer legal): nothing was paid.
  const stillCasting = Object.values((game.state as any).pendingSpellCasts || {})
    .some((entry: any) => String(entry?.cardId || '') === cardId);
  if (!stillCasting) clearLockedSpellTargets(game, gameId, playerId, cardId, fromZone);
  return true;
}
