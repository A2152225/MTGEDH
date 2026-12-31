/**
 * "return target Elf card from your graveyard": keep only graveyard cards the target phrase
 * allows (CR 115.1), using the same criteria the Oracle IR move_zone applies at resolution.
 * Phrases that depend on a resolution-time value (X, "its", "that", "equal to") are left as is.
 *
 * Public: filterGraveyardTargetsByEffectPhrase, graveyardCardMeetsPutThereThisTurn
 */
import { parseMoveZoneSingleTargetCriteria } from '../../../../rules-engine/src/oracleIRExecutorZoneOpsSingleTargetCriteria.js';
import {
  cardMatchesMoveZoneSingleTargetCriteria,
  graveyardThisTurnCriteriaFromQualifier,
  stripPutIntoGraveyardThisTurnQualifier,
} from '../../../../rules-engine/src/oracleIRExecutorZoneOpsSingleTargetMatchers.js';

const TARGET_GRAVEYARD_PHRASE =
  /\btarget\s+((?:(?!\btarget\b).)+?\bcards?)\s+(?:from|in)\s+(?:your|a|an opponent's|target player's|that player's)\s+graveyard\b/i;
const RESOLUTION_DEPENDENT = /\b(?:x|its|it|that|this|those|equal|chosen|named)\b/i;

/** "... graveyard that was put there (from the battlefield) this turn" (Lobelia Sackville-Baggins, Abyssal Harvester). */
const PUT_THERE_THIS_TURN_TAIL =
  /^\s*that (?:was|were) put there(?: from (?:the battlefield|anywhere|(?:their|a|your|its owner(?:'s)?) library))? this turn\b/i;

function putThereThisTurnQualifier(effectText: string) {
  const text = String(effectText || '').replace(/[\u2019]/g, "'");
  const match = TARGET_GRAVEYARD_PHRASE.exec(text);
  if (!match) return null;
  const tail = text.slice((match.index || 0) + match[0].length);
  const qualifierTail = PUT_THERE_THIS_TURN_TAIL.exec(tail);
  if (!qualifierTail) return null;
  const qualifier = stripPutIntoGraveyardThisTurnQualifier('card' + qualifierTail[0]);
  return qualifier.putIntoGraveyardThisTurn ? graveyardThisTurnCriteriaFromQualifier(qualifier) : null;
}

function targetPhraseTypeText(effectText: string): string | undefined {
  const match = String(effectText || '').replace(/[\u2019]/g, "'").match(TARGET_GRAVEYARD_PHRASE);
  if (!match) return undefined;
  const typeText = String(match[1] || '').replace(/\bcards\b/i, 'card').trim();
  if (!typeText || RESOLUTION_DEPENDENT.test(typeText)) return undefined;
  return typeText;
}

/** Activated abilities: enforce only the "that was put there ... this turn" qualifier. */
export function graveyardCardMeetsPutThereThisTurn(state: any, effectText: string | undefined, card: any): boolean {
  const thisTurn = putThereThisTurnQualifier(String(effectText || ''));
  if (!thisTurn) return true;
  const currentTurn = Number(state?.turnNumber ?? state?.turn ?? 0) || 0;
  return cardMatchesMoveZoneSingleTargetCriteria(card, { cardType: 'any' as const, ...thisTurn }, undefined, currentTurn);
}

export function filterGraveyardTargetsByEffectPhrase<T extends { id: string }>(
  state: any,
  effectText: string,
  targets: readonly T[],
): T[] {
  const typeText = targetPhraseTypeText(effectText);
  const baseCriteria = typeText ? parseMoveZoneSingleTargetCriteria(typeText) : null;
  const thisTurn = putThereThisTurnQualifier(effectText);
  const criteria = thisTurn ? { ...(baseCriteria || { cardType: 'any' as const }), ...thisTurn } : baseCriteria;
  if (!criteria) return [...targets];
  const currentTurn = Number(state?.turnNumber ?? state?.turn ?? 0) || 0;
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
    return !card || cardMatchesMoveZoneSingleTargetCriteria(card, criteria, undefined, currentTurn);
  });
}
