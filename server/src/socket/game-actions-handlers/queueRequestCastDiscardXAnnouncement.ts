/**
 * socket/game-actions-handlers/queueRequestCastDiscardXAnnouncement.ts
 *
 * CR 601.2b: announce X for "as an additional cost, discard X cards" before targets.
 * The mana cost has no X, so the usual Choose X step is not queued. The chosen X
 * is how many cards are discarded and the spell's X.
 * Public entry: maybeQueueRequestCastDiscardXAnnouncement.
 */

import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { detectAdditionalCost } from "../land-helpers.js";
import { typeLineMatchesAdditionalCostFilter } from "../additionalCostTypeFilter.js";
import { debug } from "../../utils/debug.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";

export function maybeQueueRequestCastDiscardXAnnouncement(args: {
  readonly game: any;
  readonly gameId: string;
  readonly playerId: string;
  readonly cardId: string;
  readonly cardName: string;
  readonly cardInHand: any;
  readonly cardForCast?: any;
  readonly oracleText: unknown;
  readonly chosenXValue?: number;
  readonly selectedFaceIndex?: number;
  readonly castSourceZone?: unknown;
  readonly options?: any;
  readonly isFreeCast?: boolean;
  readonly bypassExilePermissionCheck?: boolean;
  readonly ignoreTimingRestrictions?: boolean;
}): boolean {
  const detected = detectAdditionalCost(String(args.oracleText || ''));
  if (detected?.type !== 'discard' || detected.discardIsX !== true) return false;
  if (Number.isFinite(args.chosenXValue)) return false;

  const { game, gameId, playerId, cardId, cardName, cardInHand } = args;
  const fromHand = String(args.castSourceZone || 'hand') === 'hand';
  const hand = game.state?.zones?.[playerId]?.hand;
  const discardable = (Array.isArray(hand) ? hand : []).filter((card: any) =>
    (fromHand ? String(card?.id || '') !== String(cardId) : true)
    && typeLineMatchesAdditionalCostFilter(card?.type_line, detected.filter),
  );
  const filterLabel = detected.filter ? `${detected.filter} ` : '';

  const existing = ResolutionQueueManager
    .getStepsForPlayer(gameId, playerId as any)
    .find((step: any) =>
      step?.type === ResolutionStepType.X_VALUE_SELECTION
      && step?.spellCastXSelection === true
      && String(step?.spellCardId || '') === String(cardId),
    );
  if (!existing) {
    const card = args.cardForCast || cardInHand;
    const xSelectionStep = ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.X_VALUE_SELECTION,
      playerId: playerId as any,
      description: `Choose X for ${cardName}. Discard X ${filterLabel}cards.`,
      mandatory: true,
      sourceId: String(cardId),
      sourceName: cardName,
      sourceImage: card?.image_uris?.small || card?.image_uris?.normal,
      minValue: 0,
      maxValue: discardable.length,
      spellCastXSelection: true,
      spellCardId: String(cardId),
      spellFaceIndex: args.selectedFaceIndex,
      spellFromZone: args.castSourceZone,
      spellForcedAlternateCostId: args.options?.forcedAlternateCostId,
      spellCastWithoutPayingManaCost: args.isFreeCast === true,
      spellBypassExilePermissionCheck: args.bypassExilePermissionCheck === true,
      spellIgnoreTimingRestrictions: args.ignoreTimingRestrictions === true,
    } as any);
    persistQueuedSpellCastStepContinuation(gameId, game, {
      playerId,
      cardId,
      queuedResolutionStep: { ...(xSelectionStep as any) },
    });
  }

  debug(2, `[requestCastSpell] Queued X_VALUE_SELECTION (discard X, 0-${discardable.length}) for ${cardName}`);
  return true;
}
