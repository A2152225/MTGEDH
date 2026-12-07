/**
 * "return target Elf card from your graveyard": keep only graveyard cards the target phrase
 * allows (CR 115.1), using the same criteria the Oracle IR move_zone applies at resolution.
 * Phrases that depend on a resolution-time value (X, "its", "that", "equal to") are left as is.
 *
 * Public: filterGraveyardTargetsByEffectPhrase
 */
import { parseMoveZoneSingleTargetCriteria } from '../../../../rules-engine/src/oracleIRExecutorZoneOpsSingleTargetCriteria.js';
import { cardMatchesMoveZoneSingleTargetCriteria } from '../../../../rules-engine/src/oracleIRExecutorZoneOpsSingleTargetMatchers.js';

const TARGET_GRAVEYARD_PHRASE =
  /\btarget\s+(.+?\bcards?)\s+(?:from|in)\s+(?:your|a|an opponent's|target player's|that player's)\s+graveyard\b/i;
const RESOLUTION_DEPENDENT = /\b(?:x|its|it|that|this|those|equal|chosen|named)\b/i;

function targetPhraseTypeText(effectText: string): string | undefined {
  const match = String(effectText || '').replace(/[\u2019]/g, "'").match(TARGET_GRAVEYARD_PHRASE);
  if (!match) return undefined;
  const typeText = String(match[1] || '').replace(/\bcards\b/i, 'card').trim();
  if (!typeText || RESOLUTION_DEPENDENT.test(typeText)) return undefined;
  return typeText;
}

export function filterGraveyardTargetsByEffectPhrase<T extends { id: string }>(
  state: any,
  effectText: string,
  targets: readonly T[],
): T[] {
  const typeText = targetPhraseTypeText(effectText);
  const criteria = typeText ? parseMoveZoneSingleTargetCriteria(typeText) : null;
  if (!criteria) return [...targets];
  const zones = (state?.zones || {}) as Record<string, any>;
  const findCard = (id: string) => {
    for (const playerZones of Object.values(zones)) {
      const hit = (Array.isArray(playerZones?.graveyard) ? playerZones.graveyard : [])
        .find((card: any) => String(card?.id || '') === id);
      if (hit) return hit;
    }
    return undefined;
  };
  return targets.filter((target) => {
    const card = findCard(String(target.id));
    return !card || cardMatchesMoveZoneSingleTargetCriteria(card, criteria);
  });
}
