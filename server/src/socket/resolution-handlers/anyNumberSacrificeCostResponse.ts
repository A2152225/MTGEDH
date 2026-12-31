// Answer to the "sacrifice any number" additional cost (spellAnyNumberSacrificeCost.ts).
// Public: tryHandleAnyNumberSacrificeCost.
import type { Server } from "socket.io";
import { ResolutionStepType, type ResolutionStep, type ResolutionStepResponse } from "../../state/resolution/index.js";
import { appendCastSpellContinuationEvent } from "../resolutionSyntheticCastSocketUtils.js";
import { recordAdditionalCostRollback } from "../../state/modules/spellCastAdditionalCostRollback.js";
import { findSpellSourceCard, rollbackTargetsFirstSpellCostStep } from "../game-actions-handlers/spellTargetsBeforeAdditionalCosts.js";
import { extractOracleIrSelectionIds } from "../../state/modules/oracleIrServerZoneSync-handlers/oracleIrServerResumeAndChoiceApply.js";
import { broadcastGame } from "../util.js";
import { handleAdditionalCostPaymentResponse } from "./additionalCostPaymentResponseHandlers.js";
import { restartSpellCastAfterAdditionalCost } from "./spellCastRestartAfterAdditionalCost.js";

export async function tryHandleAnyNumberSacrificeCost(
  io: Server, game: any, gameId: string, step: ResolutionStep, response: ResolutionStepResponse,
): Promise<boolean> {
  const s = step as any;
  if (s?.spellAnyNumberSacrificeCost !== true) return false;
  const playerId = String(response.playerId);
  const effectId = String(s.sourceId || '');
  const pending = game.state?.pendingSpellCasts?.[effectId];
  if (response.cancelled) {
    rollbackTargetsFirstSpellCostStep(io, game, gameId, s, playerId);
    if (pending) delete game.state.pendingSpellCasts[effectId];
    broadcastGame(io, game, gameId);
    return true;
  }
  const allowed = new Set((s.validTargets || []).map((t: any) => String(t.id)));
  const picks = [...new Set(extractOracleIrSelectionIds(response.selections))].filter((id) => allowed.has(id));
  if (picks.length > 0) {
    await handleAdditionalCostPaymentResponse(io, game, gameId,
      { ...s, type: ResolutionStepType.ADDITIONAL_COST_PAYMENT, costType: 'sacrifice', amount: picks.length, mandatory: true },
      { ...response, selections: picks } as any);
    return true;
  }
  if (!pending) return true;
  const cardId = String(pending.cardId || s.cardId);
  const fromZone = String(pending.fromZone || 'hand');
  const card = findSpellSourceCard(game, playerId, cardId, fromZone);
  if (!card) return true;
  card.additionalCostPaid = true;
  pending.additionalCostPaid = true;
  recordAdditionalCostRollback(card, { costType: 'sacrifice' });
  appendCastSpellContinuationEvent(gameId, game, {
    playerId, cardId, resolvedStepId: String(s.id || ''), resolvedStepType: String(s.type || ''), effectId,
    pendingSpellCast: { ...pending },
    cardUpdates: { additionalCostPaid: true, additionalCostRollback: card.additionalCostRollback },
  });
  delete game.state.pendingSpellCasts[effectId];
  await restartSpellCastAfterAdditionalCost(io, gameId, playerId, cardId, fromZone, undefined, pending);
  broadcastGame(io, game, gameId);
  return true;
}
