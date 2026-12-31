import { collectOracleEffectSteps } from './trigger-runtime-wiring.js';

/**
 * Optional trigger payments that Oracle IR primary cannot gate on its own, so the
 * dedicated pay/decline prompt keeps them in every IR mode.
 */

const idOf = (value: unknown): string => String(value || '').trim();

/**
 * "Whenever a creature an opponent controls dies, you may pay {1}. If you do, return that card ..."
 * The card bound by the triggering event is an antecedent, not a choice by the player, but IR
 * execution treats preselected objects as consent and applies the payoff without charging.
 */
export function isEventBoundOptionalPaymentTrigger(item: any): boolean {
  if (!item || item.optionalTriggeredAbilityDecisionApplied === true) return false;
  if (Array.isArray(item.chosenObjectIds) && item.chosenObjectIds.length > 0) return false;
  return Boolean(
    idOf(item.boundGraveyardCardId)
    || idOf(item.effectData?.graveyardCardId)
    || idOf(item.effectData?.discardedCardId),
  );
}

/**
 * "You may pay {B} and 2 life. When you do, ...": IR keeps the combined cost only as inert
 * 'optional payment' metadata, so the follow-up would happen for free.
 */
export function isUnchargedReflexiveFixedPayment(
  parsed: { manaCost?: string; lifeAmount?: number },
  description: string,
  sourceName: string,
): boolean {
  if (parsed.manaCost && Number(parsed.lifeAmount || 0) > 0) return true;
  return (collectOracleEffectSteps(description, sourceName) as readonly any[]).some((step) => (
    step?.kind === 'grant_static_ability'
    && idOf(step?.target?.text).toLowerCase() === 'optional payment'
  ));
}
