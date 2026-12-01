/**
 * socket/resolution-handlers/spellCastRestartAfterAdditionalCost.ts
 *
 * Restarts a spell cast through requestCastSpell once one of its cast-time decisions is done:
 * an additional cost paid or declined (ADDITIONAL_COST_PAYMENT), or its targets locked before the
 * additional costs (CR 601.2c, spellCastLockTargetsForAdditionalCosts.ts). The cast options come from
 * the step's castSpellFromHandArgs first, then from the pending cast. Extracted from
 * additionalCostPaymentResponseHandlers.ts, which used three copies of it.
 * The Gift promise (announced at CR 601.2b) was made before these decisions; requestCastSpell
 * reads it off the card once and clears it, so every restart stamps it back from the pending cast.
 * Without that, Sazacap's Brew asked the gift again after its discard (and after its targets).
 * Public entry symbols: restartSpellCastAfterAdditionalCost, giftChoiceCardUpdates.
 */

import type { Server } from "socket.io";
import { requestCastSpellForSocket } from "../game-actions.js";
import { createForwardingGameActionSocket } from "../resolutionSyntheticCastSocketUtils.js";
import { games } from "../socket.js";
import { findSpellSourceCard } from "../game-actions-handlers/spellTargetsBeforeAdditionalCosts.js";

/** The pending cast's Gift choice as card flags requestCastSpell reads once (see gameActionsRequestCastSpellModes.ts). */
export function giftChoiceCardUpdates(pendingCast: any): Record<string, unknown> {
  if (!pendingCast || !('giftPromised' in pendingCast)) return {};
  const promised = pendingCast.giftPromised === true;
  return {
    giftChoiceResolved: true,
    giftPromised: promised,
    giftRecipient: promised && pendingCast.giftRecipient ? String(pendingCast.giftRecipient) : null,
    giftType: pendingCast.giftType ? String(pendingCast.giftType) : null,
  };
}

function carryGiftChoiceToCard(gameId: string, playerId: string, cardId: string, fromZone: string, pendingCast: any): void {
  const updates = giftChoiceCardUpdates(pendingCast);
  if (Object.keys(updates).length === 0) return;
  const card = findSpellSourceCard(games.get(gameId as any), playerId, cardId, fromZone);
  if (!card) return;
  for (const [key, value] of Object.entries(updates)) {
    if (value === null) delete card[key];
    else card[key] = value;
  }
}

export async function restartSpellCastAfterAdditionalCost(
  io: Server,
  gameId: string,
  playerId: string,
  cardId: string,
  fromZone: string,
  castArgs: any,
  pendingCast: any,
): Promise<void> {
  const { socket } = createForwardingGameActionSocket(io, gameId, String(playerId));
  const numberOption = (key: string): number | undefined => (Number.isFinite(castArgs?.[key])
    ? Number(castArgs[key])
    : (Number.isFinite(pendingCast?.[key]) ? Number(pendingCast[key]) : undefined));
  const flag = (key: string): boolean => castArgs?.[key] === true || pendingCast?.[key] === true;
  carryGiftChoiceToCard(gameId, playerId, cardId, fromZone, pendingCast);
  await requestCastSpellForSocket(
    io,
    socket as any,
    { gameId, cardId, faceIndex: numberOption('faceIndex'), fromZone: fromZone as any },
    {
      xValue: numberOption('xValue'),
      forcedAlternateCostId: String(castArgs?.alternateCostId || pendingCast?.forcedAlternateCostId || '').trim() || undefined,
      castWithoutPayingManaCost: flag('castWithoutPayingManaCost'),
      bypassExilePermissionCheck: flag('bypassExilePermissionCheck'),
      ignoreTimingRestrictions: flag('ignoreTimingRestrictions'),
      skipPriorityCheck: true,
    },
  );
}
