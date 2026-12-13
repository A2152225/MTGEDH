/**
 * Extracted from attack-triggers-for-creatures.ts.
 * Cluster: "attacks with another creature with greater power" condition (Training and the printed text form).
 * Public entry: attackTriggerConditionHolds.
 *
 * Training is "Whenever this creature and at least one other creature with greater power attack, put a
 * +1/+1 counter on this creature." The condition is part of the trigger event, so a lone attacker (or the
 * strongest attacker) must not queue the trigger at all.
 */
import { getEffectivePower } from '../goad-effects.js';

const GREATER_POWER_ATTACK_TRIGGER_TYPES = new Set(['training', 'attacks_with_greater_power_creature']);

/** True when the trigger has no attack-declaration condition, or its condition holds for this attack. */
export function attackTriggerConditionHolds(
  trigger: { readonly triggerType?: unknown },
  attacker: any,
  attackingCreatures: readonly any[],
  gameState?: unknown,
): boolean {
  if (!GREATER_POWER_ATTACK_TRIGGER_TYPES.has(String(trigger.triggerType || ''))) return true;
  const attackerId = String(attacker?.id || '');
  const controllerId = String(attacker?.controller || '');
  const ownPower = getEffectivePower(attacker, gameState);
  return attackingCreatures.some((other) =>
    other
    && String(other.id || '') !== attackerId
    && String(other.controller || '') === controllerId
    && getEffectivePower(other, gameState) > ownPower);
}
