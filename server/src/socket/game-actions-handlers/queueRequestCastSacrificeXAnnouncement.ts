/**
 * socket/game-actions-handlers/queueRequestCastSacrificeXAnnouncement.ts
 *
 * CR 601.2b: announce X for "as an additional cost, sacrifice X <permanents>" before targets.
 * The mana cost has no X, so the usual Choose X step is not queued. The chosen X
 * is how many permanents are sacrificed and the spell's X.
 * Public entry: maybeQueueRequestCastSacrificeXAnnouncement.
 */

import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { detectAdditionalCost } from "../land-helpers.js";
import { permanentMatchesAdditionalCostTypeFilter } from "../additionalCostTypeFilter.js";
import { debug } from "../../utils/debug.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";

export function maybeQueueRequestCastSacrificeXAnnouncement(args: {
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
  if (detected?.type !== 'sacrifice' || detected.sacrificeIsX !== true) return false;
  if (Number.isFinite(args.chosenXValue)) return false;

  const { game, gameId, playerId, cardId, cardName, cardInHand } = args;
  const battlefield = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
  const eligible = battlefield.filter((p: any) =>
    String(p?.controller || '') === String(playerId)
    && permanentMatchesAdditionalCostTypeFilter(p, detected.filter, game.state),
  );
  const filterLabel = detected.filter ? detected.filter : 'permanent';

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
      description: 'Choose X for ' + cardName + '. Sacrifice X ' + filterLabel + '(s).',
      mandatory: true,
      sourceId: String(cardId),
      sourceName: cardName,
      sourceImage: card?.image_uris?.small || card?.image_uris?.normal,
      minValue: 0,
      maxValue: eligible.length,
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

  debug(2, '[requestCastSpell] Queued X_VALUE_SELECTION (sacrifice X, 0-' + eligible.length + ') for ' + cardName);
  return true;
}
