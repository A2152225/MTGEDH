/**
 * socket/game-actions-handlers/castSpellFromHandAdditionalCostState.ts
 *
 * castSpellFromHand additional-cost state: which additional cost applies (oracle text, Swamp
 * sacrifice / targeted life tax statics, madness or kicker life, kicker return, Blitz / graveyard
 * Bestow extras) and the markers that say a cost was already paid, declined or resolved.
 * Split from gameActionsCastSpellFromHandAdditionalCosts.ts (size limit).
 * Public entry symbols: AdditionalCost, CastSpellFromHandCostPromptState, CastSpellFromHandCostPromptContext,
 * resolveCastSpellFromHandAdditionalCost, readCastSpellFromHandCostMarkers.
 */
import type { Server, Socket } from "socket.io";
import type { PaymentItem } from "../../../../shared/src/index.js";
import { getEffectiveAdditionalCost } from "./gameActionsAdditionalCastCosts.js";
import { batch113SwampSacrificeCount, batch113TargetLifeTax } from "../../state/modules/batch113Remaining.js";
import { takeFirstBlitzOrGraveyardBestowAdditionalCost } from "./gameActionsBlitzAndGraveyardBestowCosts.js";
import { toCollectEvidenceAdditionalCost } from "./collectEvidenceCastContinuation.js";
import { madnessPayLifeAdditionalCost } from "../madnessCastOffer.js";
import { takeKickerPayLifeAdditionalCost } from "../../state/modules/kickerPayLifeCost.js";
import { takeKickerReturnCreatureAdditionalCost } from "../../state/modules/kickerReturnCreatureCost.js";
import { takeKickerNonManaAdditionalCost } from "./nonManaKickerCastCost.js";

export type AdditionalCost = ReturnType<typeof getEffectiveAdditionalCost>;

/** Values the prompts may update (an auto-declined Bargain / Teamwork marks the cast targets). */
export type CastSpellFromHandCostPromptState = {
  targets: any;
  bargainResolved: boolean;
  wasBargained: boolean | null;
  teamworkResolved: boolean;
  teamworkWasPaid: boolean | null;
};

export type CastSpellFromHandCostPromptContext = {
  io: Server;
  socket: Socket;
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardInHand: any;
  oracleText: string;
  payment: PaymentItem[] | undefined;
  xValue: number | undefined;
  alternateCostId: string | undefined;
  convokeTappedCreatures: string[] | undefined;
  zones: any;
  state: CastSpellFromHandCostPromptState;
};

export function resolveCastSpellFromHandAdditionalCost(args: {
  game: any;
  playerId: string;
  cardInHand: any;
  oracleText: string;
  targets: any;
  alternateCostId: string | undefined;
  castSourceZone?: string;
  sourceZone?: string;
}): AdditionalCost {
  const { game, playerId, cardInHand, oracleText, targets, alternateCostId } = args;
  // Check for additional costs (discard a card, sacrifice, etc.)
  // This handles cards like Seize the Spoils, Faithless Looting, etc.
  let additionalCost = getEffectiveAdditionalCost(cardInHand, oracleText);
  const swampCount = batch113SwampSacrificeCount(game.state, playerId, String(cardInHand?.mana_cost || cardInHand?.manaCost || ''), 'spell');
  if (swampCount > 0 && !additionalCost) additionalCost = { type: 'sacrifice', amount: swampCount, filter: 'swamp' } as any;
  const lifeTax = batch113TargetLifeTax(game.state, playerId, targets);
  if (lifeTax > 0 && !additionalCost) additionalCost = { type: 'pay_life', amount: lifeTax } as any;
  const blitzOrBestowExtra = takeFirstBlitzOrGraveyardBestowAdditionalCost({
    oracleText,
    alternateCostId,
    sourceZone: String((args as any).castSourceZone || (args as any).sourceZone || cardInHand?.zone || '') ,
  });
  if (!additionalCost) {
    const madnessLifeCost = madnessPayLifeAdditionalCost(oracleText, alternateCostId);
    if (madnessLifeCost) additionalCost = madnessLifeCost as any;
  }
  if (!additionalCost) {
    const kickerLifeCost = takeKickerPayLifeAdditionalCost({ oracleText, alternateCostId, card: cardInHand });
    if (kickerLifeCost) additionalCost = kickerLifeCost as any;
  }
  if (!additionalCost) {
    const kickerReturnCost = takeKickerReturnCreatureAdditionalCost({ oracleText, alternateCostId, card: cardInHand });
    if (kickerReturnCost) additionalCost = kickerReturnCost as any;
  }
  if (!additionalCost) {
    const kickerCost = takeKickerNonManaAdditionalCost({ oracleText, alternateCostId, card: cardInHand });
    if (kickerCost) additionalCost = kickerCost as any;
  }
  if (!additionalCost && blitzOrBestowExtra) {
    if (blitzOrBestowExtra.type === 'pay_life') {
  additionalCost = { type: 'pay_life', amount: blitzOrBestowExtra.amount } as any;
    } else if (blitzOrBestowExtra.type === 'discard') {
  additionalCost = { type: 'discard', amount: blitzOrBestowExtra.count } as any;
    } else if (blitzOrBestowExtra.type === 'collect_evidence') {
  additionalCost = toCollectEvidenceAdditionalCost(blitzOrBestowExtra.required, blitzOrBestowExtra.mandatory === true) as any;
    }
  }
  return additionalCost;
}

export function readCastSpellFromHandCostMarkers(payment: PaymentItem[] | undefined, targets: any, cardInHand: any, oracleText: string) {
  const additionalCostPaid = (payment as any[])?.some((p: any) => p && p.additionalCostPaid === true) ||
                              (targets as any)?.additionalCostPaid === true ||
                              (cardInHand as any)?.payLifeAdditionalCostResolved === true ||
                              ((cardInHand as any)?.additionalCostPaid === true && String((cardInHand as any)?.additionalCostMethod || '') === 'pay_life');

  // Bargain (WOE): optional additional cost while casting.
  // We treat this as a replay-stable, explicit player choice: either they sacrificed (wasBargained=true)
  // or they declined / had no legal targets (wasBargained=false). If untracked, keep it null.
  const hasBargain = /\bbargain\b/i.test(String(oracleText || ''));
  const bargainMarker = (payment as any[])?.find((p: any) =>
    p &&
    (p.bargainResolved === true ||
      p.wasBargained === true ||
      p.wasBargained === false ||
      p.bargained === true ||
      p.bargained === false)
  );
  const bargainResolved =
    bargainMarker?.bargainResolved === true ||
    (targets as any)?.bargainResolved === true ||
    (cardInHand as any)?.bargainResolved === true;
  const rawWasBargained =
    bargainMarker?.wasBargained ??
    bargainMarker?.bargained ??
    (targets as any)?.wasBargained ??
    (targets as any)?.bargained ??
    (cardInHand as any)?.wasBargained ??
    (cardInHand as any)?.bargained;
  const wasBargained = typeof rawWasBargained === 'boolean' ? rawWasBargained : null;

  const teamworkMarker = (payment as any[])?.find((p: any) => p && p.teamworkResolved === true);
  const teamworkResolved =
    teamworkMarker?.teamworkResolved === true ||
    (targets as any)?.teamworkResolved === true ||
    (cardInHand as any)?.teamworkResolved === true;
  const rawTeamworkWasPaid =
    teamworkMarker?.teamworkWasPaid ??
    (targets as any)?.teamworkWasPaid ??
    (cardInHand as any)?.teamworkWasPaid;
  const teamworkWasPaid = typeof rawTeamworkWasPaid === 'boolean' ? rawTeamworkWasPaid : null;

  // Collect-evidence additional cost markers (optional costs must avoid re-prompt loops).
  const collectEvidenceMarker = (payment as any[])?.find((p: any) =>
    p && (p.collectEvidenceResolved === true || p.evidenceCollected === true || p.evidenceWasCollected === true || p.collectedEvidence === true)
  );
  const collectEvidenceResolved =
    collectEvidenceMarker?.collectEvidenceResolved === true ||
    (targets as any)?.collectEvidenceResolved === true ||
    (cardInHand as any)?.collectEvidenceResolved === true;
  const evidenceCollected =
    collectEvidenceMarker?.evidenceCollected === true ||
    collectEvidenceMarker?.evidenceWasCollected === true ||
    collectEvidenceMarker?.collectedEvidence === true ||
    (targets as any)?.evidenceCollected === true ||
    (targets as any)?.evidenceWasCollected === true ||
    (targets as any)?.collectedEvidence === true ||
    (cardInHand as any)?.evidenceCollected === true ||
    (cardInHand as any)?.evidenceWasCollected === true ||
    (cardInHand as any)?.collectedEvidence === true;

  return {
    additionalCostPaid,
    hasBargain,
    bargainResolved,
    wasBargained,
    teamworkResolved,
    teamworkWasPaid,
    collectEvidenceResolved,
    evidenceCollected,
  };
}
