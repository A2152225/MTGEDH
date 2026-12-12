/**
 * Additional cost "exile a creature card from your graveyard" (Corpse Explosion, Corpse Lunge).
 * Public: queueExileGraveyardAdditionalCost, applyExileGraveyardAdditionalCost.
 */

import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { typeLineMatchesAdditionalCostFilter } from "../additionalCostTypeFilter.js";
import { stampExiledCostCards } from "../../state/modules/spellCastAdditionalCostRollback.js";
import { persistQueuedSpellCastStepContinuation } from "./gameActionsSpellCopyHeroicTriggers.js";
import { debug } from "../../utils/debug.js";

export function queueExileGraveyardAdditionalCost(args: {
  additionalCost: any;
  additionalCostPaid: boolean;
  game: any;
  gameId: string;
  playerId: string;
  cardId: string;
  cardName: string;
  card: any;
  effectId: string;
  castSourceZone?: string;
  selectedFaceIndex?: number;
  chosenXValue?: number;
  options?: any;
  isFreeCast?: boolean;
  bypassExilePermissionCheck?: boolean;
  ignoreTimingRestrictions?: boolean;
  emitError: (payload: { code: string; message: string }) => void;
}): any | 'error' | null {
  if (args.additionalCostPaid || args.additionalCost?.type !== 'exile_graveyard') return null;
  const amount = Math.max(1, Math.floor(Number(args.additionalCost.amount || 1)));
  const zones = args.game.state?.zones?.[args.playerId] || {};
  const graveyard = Array.isArray(zones.graveyard) ? zones.graveyard : [];
  const legal = graveyard.filter((card: any) =>
    typeLineMatchesAdditionalCostFilter(card?.type_line, args.additionalCost.filter),
  );
  if (legal.length < amount) {
    delete args.game.state?.pendingSpellCasts?.[args.effectId];
    const filter = args.additionalCost.filter ? `${args.additionalCost.filter} ` : '';
    args.emitError({
      code: 'CANNOT_PAY_COST',
      message: `Cannot cast ${args.cardName}: You need to exile ${amount} ${filter}card(s) from your graveyard but only have ${legal.length}.`,
    });
    return 'error';
  }

  const filterLabel = args.additionalCost.filter ? `${args.additionalCost.filter} ` : '';
  const step = ResolutionQueueManager.addStep(args.gameId, {
    type: ResolutionStepType.ADDITIONAL_COST_PAYMENT,
    playerId: args.playerId as any,
    sourceId: args.effectId,
    sourceName: args.cardName,
    sourceImage: args.card?.image_uris?.small || args.card?.image_uris?.normal,
    description: `As an additional cost to cast ${args.cardName}, exile ${amount} ${filterLabel}card${amount > 1 ? 's' : ''} from your graveyard.`,
    mandatory: true,
    cardId: args.cardId,
    cardName: args.cardName,
    costType: 'exile_graveyard',
    amount,
    filter: args.additionalCost.filter || undefined,
    title: `Exile ${amount} ${filterLabel}card${amount > 1 ? 's' : ''} to cast ${args.cardName}`,
    imageUrl: args.card?.image_uris?.small || args.card?.image_uris?.normal,
    availableCards: legal.map((card: any) => ({
      id: card.id,
      name: card.name,
      imageUrl: card.image_uris?.small || card.image_uris?.normal,
      typeLine: card.type_line,
      power: card.power,
    })),
    castSpellFromHandArgs: {
      cardId: args.cardId,
      faceIndex: args.selectedFaceIndex,
      fromZone: args.castSourceZone,
      xValue: args.chosenXValue,
      alternateCostId: args.options?.forcedAlternateCostId,
      castWithoutPayingManaCost: args.isFreeCast === true,
      bypassExilePermissionCheck: args.bypassExilePermissionCheck === true,
      ignoreTimingRestrictions: args.ignoreTimingRestrictions === true,
      skipPriorityCheck: true,
    },
  } as any);

  persistQueuedSpellCastStepContinuation(args.gameId, args.game, {
    playerId: args.playerId,
    cardId: args.cardId,
    effectId: args.effectId,
    pendingSpellCast: { ...(args.game.state?.pendingSpellCasts?.[args.effectId] || {}) },
    queuedResolutionStep: { ...(step as any) },
  });
  debug(2, `[requestCastSpell] Queued graveyard exile additional cost for ${args.cardName}`);
  return step;
}

export function applyExileGraveyardAdditionalCost(zones: any, spellCard: any, selectedIds: readonly string[]): any[] {
  const graveyard = Array.isArray(zones?.graveyard) ? zones.graveyard : [];
  if (!Array.isArray(zones.exile)) zones.exile = [];
  const moved: any[] = [];
  for (const id of selectedIds) {
    const index = graveyard.findIndex((card: any) => card && String(card.id) === String(id));
    if (index < 0) continue;
    const [card] = graveyard.splice(index, 1);
    zones.exile.push({ ...card, zone: 'exile' });
    moved.push(card);
  }
  zones.graveyardCount = graveyard.length;
  zones.exileCount = zones.exile.length;
  stampExiledCostCards(spellCard, moved);
  return moved;
}
