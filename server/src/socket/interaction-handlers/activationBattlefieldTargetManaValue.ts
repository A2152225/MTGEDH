/**
 * socket/interaction-handlers/activationBattlefieldTargetManaValue.ts
 *
 * "Return target creature with mana value X or less to its owner's hand" (Quillmane Baku) names a mana-value limit on the
 * battlefield target. The target list for activated abilities ignored it, so a creature of any mana value was offered
 * (CR 115.1, 202.3). X is already replaced by the announced value in the text this reads.
 *
 * Public entry symbols: parseBattlefieldTargetManaValueLimit, permanentMeetsManaValueLimit.
 */

import { cardManaValue } from "../../state/utils.js";

export type ManaValueLimit = { min?: number; max?: number };

export function parseBattlefieldTargetManaValueLimit(abilityText: string): ManaValueLimit | null {
  const text = String(abilityText || '').toLowerCase();
  const clause = text.match(/\btarget\b[^.:;]*?\bwith\s+(?:converted\s+)?mana\s+(?:value|cost)\s+(?:exactly\s+)?(\d+)(?:\s+or\s+(less|fewer|greater|more))?/);
  if (!clause) return null;
  const n = Number(clause[1]);
  if (!Number.isFinite(n)) return null;
  if (clause[2] === 'less' || clause[2] === 'fewer') return { max: n };
  if (clause[2] === 'greater' || clause[2] === 'more') return { min: n };
  return { min: n, max: n };
}

/**
 * Adds the mana-value limit named in the ability text to parsed target requirements that carry none
 * (buildActivatedAbilityValidTargets already filters permanents by targetFilter*ManaValue).
 */
export function withBattlefieldTargetManaValueLimit<T extends Record<string, any>>(reqs: T, abilityText: string): T {
  const hasLimit = ['targetFilterExactManaValue', 'targetFilterMinManaValue', 'targetFilterMaxManaValue']
    .some((key) => typeof reqs?.[key] === 'number');
  if (hasLimit) return reqs;
  const limit = parseBattlefieldTargetManaValueLimit(abilityText);
  if (!limit) return reqs;
  if (limit.min !== undefined && limit.min === limit.max) return { ...reqs, targetFilterExactManaValue: limit.min };
  return {
    ...reqs,
    ...(limit.min !== undefined ? { targetFilterMinManaValue: limit.min } : null),
    ...(limit.max !== undefined ? { targetFilterMaxManaValue: limit.max } : null),
  };
}

export function permanentMeetsManaValueLimit(permanent: any, limit: ManaValueLimit | null): boolean {
  if (!limit) return true;
  const value = cardManaValue(permanent?.card);
  if (typeof limit.min === 'number' && value < limit.min) return false;
  if (typeof limit.max === 'number' && value > limit.max) return false;
  return true;
}
