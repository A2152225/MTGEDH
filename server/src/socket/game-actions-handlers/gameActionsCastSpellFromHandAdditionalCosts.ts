/**
 * Origin parent: server/src/socket/game-actions.ts
 *
 * Cluster moved: handleCastSpellFromHand additional-cost prompts (Bargain,
 * collect evidence, Teamwork, Behold, discard, sacrifice, pay life, Squad)
 * from CR 601.2b. The prompts live in castSpellFromHandOptionalCostPrompts.ts,
 * castSpellFromHandBeholdCostPrompt.ts and castSpellFromHandMandatoryCostPrompts.ts; which cost
 * applies and its paid markers in castSpellFromHandAdditionalCostState.ts. A targeted spell whose
 * cost can wait for its targets goes through requestCastSpell instead (CR 601.2c before 601.2h,
 * castSpellFromHandTargetsFirstRoute.ts).
 *
 * Public entry symbols: tryPromptCastSpellAdditionalCostsFromHand.
 */
import type { Server, Socket } from "socket.io";
import type { PaymentItem } from "../../../../shared/src/index.js";
import { tryQueueOnCastKeywordPrompts } from "./gameActionsOnCastKeywordPrompts.js";
import {
  readCastSpellFromHandCostMarkers,
  resolveCastSpellFromHandAdditionalCost,
  type AdditionalCost,
  type CastSpellFromHandCostPromptContext,
} from "./castSpellFromHandAdditionalCostState.js";
import { tryPromptCastSpellFromHandBeholdCost } from "./castSpellFromHandBeholdCostPrompt.js";
import { tryPromptCastSpellFromHandMandatoryCost } from "./castSpellFromHandMandatoryCostPrompts.js";
import { queueOfferingPrompt, queueSplicePrompt } from "../../state/modules/keywordPrintedSpecials.js";
import {
  tryPromptCastSpellFromHandBargainCost,
  tryPromptCastSpellFromHandCollectEvidenceCost,
  tryPromptCastSpellFromHandTeamworkCost,
} from "./castSpellFromHandOptionalCostPrompts.js";

export type CastSpellAdditionalCostsFromHandArgs = {
  io: Server;
  socket: Socket;
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardInHand: any;
  oracleText: string;
  payment: PaymentItem[] | undefined;
  targets: any;
  xValue: number | undefined;
  alternateCostId: string | undefined;
  convokeTappedCreatures: string[] | undefined;
  shouldSkipAllPrompts: boolean;
  zones: any;
};

export type CastSpellAdditionalCostsFromHandContinue = {
  kind: "continue";
  targets: any;
  additionalCost: AdditionalCost;
  additionalCostPaid: boolean;
  bargainResolved: boolean;
  wasBargained: boolean | null;
  teamworkResolved: boolean;
  teamworkWasPaid: boolean | null;
  evidenceCollected: boolean;
};

export function tryPromptCastSpellAdditionalCostsFromHand(
  args: CastSpellAdditionalCostsFromHandArgs,
): CastSpellAdditionalCostsFromHandContinue | void {
  const {
    game,
    gameId,
    playerId,
    cardId,
    cardInHand,
    oracleText,
    payment,
    xValue,
    alternateCostId,
    convokeTappedCreatures,
    shouldSkipAllPrompts,
  } = args;
  const { targets } = args;

  const additionalCost = resolveCastSpellFromHandAdditionalCost(args as any);
  if (tryQueueOnCastKeywordPrompts({
    game,
    gameId,
    playerId: String(playerId),
    cardId,
    cardName: String(cardInHand?.name || 'Spell'),
    card: cardInHand,
    oracleText,
    skip: shouldSkipAllPrompts,
    sourceImage: cardInHand?.image_uris?.small || cardInHand?.image_uris?.normal,
    castSpellFromHandArgs: {
      cardId,
      payment,
      targets,
      xValue,
      alternateCostId,
      convokeTappedCreatures,
    },
  })) {
    return;
  }
  const markers = readCastSpellFromHandCostMarkers(payment, targets, cardInHand, oracleText);
  const { additionalCostPaid, collectEvidenceResolved, evidenceCollected } = markers;
  const ctx: CastSpellFromHandCostPromptContext = {
    ...args,
    state: {
      targets,
      bargainResolved: markers.bargainResolved,
      wasBargained: markers.wasBargained,
      teamworkResolved: markers.teamworkResolved,
      teamworkWasPaid: markers.teamworkWasPaid,
    },
  };

  if (tryPromptCastSpellFromHandBargainCost(ctx, markers.hasBargain, shouldSkipAllPrompts)) return;
  if (!shouldSkipAllPrompts && !(cardInHand as any).offeringResolved) {
    const offeringMatch = String(oracleText || '').match(/\b([A-Za-z]+) offering\b/);
    if (offeringMatch) {
      const targets = (game.state?.battlefield || []).filter((permanent: any) => (
        permanent
        && permanent.controller === playerId
        && new RegExp(offeringMatch[1], 'i').test(String(permanent.card?.type_line || ''))
      ));
      if (queueOfferingPrompt({
        gameId, playerId: String(playerId), cardId: String(cardId), cardName: String(cardInHand?.name || 'Spell'),
        offeringType: offeringMatch[1], targets,
      })) return;
    }
  }
  if (!shouldSkipAllPrompts && /arcane/i.test(String(cardInHand?.type_line || '')) && !(cardInHand as any).spliceResolved) {
    const spliceCards = ((game.state?.zones?.[playerId]?.hand || []) as any[]).filter((card: any) => (
      card && card.id !== cardId && /\bsplice onto arcane\b/i.test(String(card.oracle_text || ''))
    ));
    if (queueSplicePrompt({
      gameId, playerId: String(playerId), cardId: String(cardId), cardName: String(cardInHand?.name || 'Spell'),
      cards: spliceCards,
    })) return;
  }
  if (tryPromptCastSpellFromHandCollectEvidenceCost(ctx, additionalCost, collectEvidenceResolved, shouldSkipAllPrompts)) return;
  if (tryPromptCastSpellFromHandTeamworkCost(ctx, additionalCost, shouldSkipAllPrompts)) return;
  if (tryPromptCastSpellFromHandBeholdCost(ctx, additionalCost, additionalCostPaid, shouldSkipAllPrompts)) return;
  if (tryPromptCastSpellFromHandMandatoryCost(ctx, additionalCost, additionalCostPaid, shouldSkipAllPrompts)) return;

  return {
    kind: "continue",
    targets: ctx.state.targets,
    additionalCost,
    additionalCostPaid,
    bargainResolved: ctx.state.bargainResolved,
    wasBargained: ctx.state.wasBargained,
    teamworkResolved: ctx.state.teamworkResolved,
    teamworkWasPaid: ctx.state.teamworkWasPaid,
    evidenceCollected,
  };
}
