/**
 * Shared pending-X-activation shape for TableLayout's X picker, including
 * "Remove X counters" costs that cap max X at the permanent's counters.
 *
 * Public entry symbols: PendingXActivation, LastEmitWithoutX, buildPendingXActivationFromAbility.
 */

import {
  removeXCountersPickerProps,
} from '../../utils/activatedAbilityParser-handlers/removeXCountersCost';

export type PendingXActivation = {
  permanentId: string;
  abilityId: string;
  cardName: string;
  abilityText?: string;
  xCount: number;
  affordableXHint?: number;
  /** Set when the X prompt is for cycling a card in hand (emits activateCycling). */
  cyclingCardId?: string;
  /** Cap for the picker. Remove-X-counters costs use the permanent's matching counters. */
  maxValue?: number;
  /** Prompt heading, e.g. "Remove X +1/+1 counters". */
  titleText?: string;
};

export type LastEmitWithoutX = {
  permanentId: string;
  abilityId: string;
};

export function buildPendingXActivationFromAbility(args: {
  permanentId: string;
  abilityId: string;
  cardName: string;
  ability: {
    cost?: string;
    effect?: string;
    description?: string;
    xCount?: number;
    label?: string;
  };
  counters?: Record<string, number> | null;
  totalFloatingMana?: number;
}): PendingXActivation {
  const xCount = Math.max(1, Number(args.ability.xCount || 1));
  const removeX = removeXCountersPickerProps(String(args.ability.cost || ''), args.counters);
  const floating = Number(args.totalFloatingMana) || 0;
  return {
    permanentId: args.permanentId,
    abilityId: args.abilityId,
    cardName: args.cardName,
    abilityText: args.ability.effect || args.ability.description,
    xCount,
    affordableXHint: removeX ? undefined : (floating > 0 ? Math.floor(floating / xCount) : undefined),
    maxValue: removeX ? removeX.maxValue : undefined,
    titleText: removeX?.titleText,
  };
}
