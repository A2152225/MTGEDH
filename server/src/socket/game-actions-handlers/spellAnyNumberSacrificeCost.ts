// "As an additional cost to cast this spell, sacrifice any number of creatures." (Vicious Betrayal,
// Corpse Cobble). The caster picks zero or more permanents in a TARGET_SELECTION prompt; the picks
// then go through the ordinary sacrifice additional-cost payment.
// Public: ANY_NUMBER_SACRIFICE, getRequestCastAdditionalCost, queueAnyNumberSacrificeCost.
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import type { AdditionalCostResult } from "../land-helpers.js";
import { permanentMatchesAdditionalCostTypeFilter } from "../additionalCostTypeFilter.js";
import { getEffectiveAdditionalCost } from "./gameActionsAdditionalCastCosts.js";
import { withoutLockedTargets } from "./spellTargetsBeforeAdditionalCosts.js";
import { takeKickerNonManaAdditionalCost } from "./nonManaKickerCastCost.js";

export const ANY_NUMBER_SACRIFICE = 'sacrifice_any_number';
const PATTERN = /as an additional cost to cast this spell, sacrifice any number of (creature|artifact|land|enchantment|permanent)s\./i;

/** The additional cost requestCastSpell asks for. */
export function getRequestCastAdditionalCost(card: any, oracleText: string, options?: any): AdditionalCostResult | null {
  const known = getEffectiveAdditionalCost(card, oracleText);
  if (known) return known;
  const match = String(oracleText || '').match(PATTERN);
  if (match) return { type: ANY_NUMBER_SACRIFICE, amount: 0, filter: match[1].toLowerCase() } as any;
  return takeKickerNonManaAdditionalCost({ oracleText, card, options }) as AdditionalCostResult | null;
}

export function queueAnyNumberSacrificeCost(args: {
  game: any; gameId: string; playerId: string; cardId: string; cardName: string; card: any;
  additionalCost: any; effectId: string; lockedTargets: string[] | null; sourceImage?: string;
}): any | null {
  const filter = String(args.additionalCost.filter || 'creature');
  const pool = withoutLockedTargets(((args.game.state?.battlefield || []) as any[]).filter((p) =>
    p && String(p.controller || '') === args.playerId && permanentMatchesAdditionalCostTypeFilter(p, filter, args.game.state)), args.lockedTargets, args.card?.oracle_text);
  if (pool.length === 0) return null;
  const description = 'As an additional cost to cast ' + args.cardName + ', sacrifice any number of ' + filter + 's.';
  const step = ResolutionQueueManager.addStep(args.gameId, {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: args.playerId as any,
    sourceId: args.effectId,
    sourceName: args.cardName,
    sourceImage: args.sourceImage,
    description,
    title: description,
    mandatory: true,
    cardId: args.cardId,
    cardName: args.cardName,
    costType: 'sacrifice',
    filter,
    spellAnyNumberSacrificeCost: true,
    validTargets: pool.map((p: any) => ({
      id: String(p.id), name: p.card?.name || 'Unknown', label: p.card?.name || 'Unknown', description: p.card?.type_line || filter,
      type: 'permanent', controller: args.playerId, typeLine: p.card?.type_line,
      imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
    })),
    targetTypes: [filter],
    minTargets: 0,
    maxTargets: pool.length,
    targetDescription: 'any number of ' + filter + 's to sacrifice',
  } as any);
  return { ...(step as any) };
}
