/**
 * socket/game-actions-handlers/castSpellFromHandTargetsFirstRoute.ts
 *
 * CR 601.2c before 601.2h on the direct castSpellFromHand path. A targeted spell whose additional
 * cost (sacrifice, discard, reveal, remove counters, Teamwork, pay N life) is still unpaid goes
 * through requestCastSpell, which chooses the targets first, then the cost, then mana
 * (spellTargetsBeforeAdditionalCosts.ts). Targets already supplied with the request are locked so
 * they are not asked for again and can't be used to pay the cost. Completion calls
 * (skipInteractivePrompts) and paid costs are left alone.
 * Public entry symbols: tryRouteCastSpellFromHandTargetsFirst.
 */

import type { Server, Socket } from "socket.io";
import type { PaymentItem } from "../../../../shared/src/index.js";
import { debug } from "../../utils/debug.js";
import { requestCastSpellForSocket } from "../game-actions.js";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import { readCastSpellFromHandCostMarkers } from "./castSpellFromHandAdditionalCostState.js";
import { getRequestCastAdditionalCost } from "./spellAnyNumberSacrificeCost.js";
import { readLockedSpellTargets, shouldChooseTargetsBeforeAdditionalCosts } from "./spellTargetsBeforeAdditionalCosts.js";

function chosenTargetIds(targets: any): string[] {
  if (!Array.isArray(targets)) return [];
  return targets
    .map((target: any) => (typeof target === 'string' ? target : String(target?.id ?? target?.targetId ?? '')))
    .filter(Boolean);
}

export async function tryRouteCastSpellFromHandTargetsFirst(args: {
  io: Server;
  socket: Socket;
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardInHand: any;
  oracleText: string;
  targets: any;
  payment: PaymentItem[] | undefined;
  shouldSkipAllPrompts: boolean;
  castSourceZone: string;
  selectedFaceIndex: number | undefined;
  xValue: number | undefined;
  alternateCostId: string | undefined;
  bypassExilePermissionCheck: boolean | undefined;
  ignoreTimingRestrictions: boolean | undefined;
  skipPriorityCheck: boolean | undefined;
}): Promise<boolean> {
  const { game, gameId, playerId, cardId, cardInHand, oracleText } = args;
  if (args.shouldSkipAllPrompts || !/\btarget\b/i.test(String(oracleText || ''))) return false;
  const additionalCost = getRequestCastAdditionalCost(cardInHand, oracleText, { forcedAlternateCostId: args.alternateCostId });
  const { additionalCostPaid } = readCastSpellFromHandCostMarkers(args.payment, args.targets, cardInHand, oracleText);
  if (!shouldChooseTargetsBeforeAdditionalCosts(additionalCost, additionalCostPaid, readLockedSpellTargets(cardInHand))) return false;

  const chosen = chosenTargetIds(args.targets);
  if (chosen.length > 0) {
    cardInHand.lockedSpellTargets = chosen.slice();
    appendCastSpellContinuationEvent(gameId, game, { playerId, cardId, cardUpdates: { lockedSpellTargets: chosen.slice() } });
  }
  debug(2, `[castSpellFromHand] ${String(cardInHand?.name || cardId)}: targets before its additional cost; continuing through requestCastSpell`);
  await requestCastSpellForSocket(
    args.io,
    args.socket,
    { gameId, cardId, faceIndex: args.selectedFaceIndex, fromZone: args.castSourceZone },
    {
      xValue: args.xValue,
      forcedAlternateCostId: args.alternateCostId,
      castWithoutPayingManaCost: args.alternateCostId === 'free' || cardInHand?.castWithoutPayingManaCost === true,
      bypassExilePermissionCheck: args.bypassExilePermissionCheck === true,
      ignoreTimingRestrictions: args.ignoreTimingRestrictions === true,
      skipPriorityCheck: args.skipPriorityCheck === true,
    },
  );
  return true;
}
