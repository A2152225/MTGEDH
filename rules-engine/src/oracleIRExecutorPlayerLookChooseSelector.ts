// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: look-choose selector matching (normalize/split/term/mana-limit/cardMatches).
// Public entries: normalizeLookChooseSelectorText, splitLookChooseSelectorTerms,
// resolveLookChooseManaValueLimit, cardMatchesLookChooseSelector.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  getCardManaValue,
  getCardTypeLineLower,
} from './oracleIRExecutorPlayerUtils';
import {
  cardMatchesMoveZoneSingleTargetCriteria,
  parseMoveZoneSingleTargetCriteria,
  parseSimpleCardTypeFromText,
} from './oracleIRExecutorZoneOps';

export function normalizeLookChooseSelectorText(value: string): string {
  return String(value || '')
    .replace(/^an?\s+/i, '')
    .replace(/\s+card$/i, '')
    .trim();
}

function normalizeLookChooseManaValueSelector(value: string): string {
  return normalizeLookChooseSelectorText(value)
    .replace(/^(?:any number of)\s+/i, '')
    .replace(/\s+cards?\s+with\s+mana\s+value/i, ' with mana value')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitLookChooseSelectorTerms(value: string): string[] {
  const normalized = normalizeLookChooseSelectorText(value)
    .replace(/\s+and\/or\s+/gi, ',')
    .replace(/\s*,\s*or\s+/gi, ',')
    .replace(/\s+or\s+/gi, ',')
    .replace(/\s*,\s*/g, ',')
    .trim();
  if (!normalized) return [];
  return normalized
    .split(',')
    .map(part => part.trim().toLowerCase())
    .filter(Boolean);
}

const COLOR_LETTERS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

function cardHasColor(card: any, letter: string): boolean {
  const listed = card?.colors || card?.card?.colors;
  if (Array.isArray(listed) && listed.some((color: unknown) => String(color || '').toUpperCase() === letter)) return true;
  const cost = String(card?.mana_cost || card?.card?.mana_cost || '').toUpperCase();
  return cost.includes(`{${letter}}`);
}

function cardMatchesLookChooseTerm(card: any, term: string): boolean {
  const normalizedTerm = String(term || '')
    .trim()
    .toLowerCase()
    .replace(/^an?\s+/i, '')
    .replace(/\s+cards?$/i, '')
    .trim();
  if (!normalizedTerm) return false;
  if (normalizedTerm === 'the top') return true;
  if (/doctor'?s companion/.test(normalizedTerm)) {
    const oracle = String(card?.oracle_text || card?.card?.oracle_text || '');
    return /doctor'?s companion/i.test(oracle);
  }

  const colorTerm = normalizedTerm.match(/^(white|blue|black|red|green)(?:\s+(creature|artifact|enchantment|instant|sorcery|planeswalker|land|battle))?$/);
  if (colorTerm) {
    const letter = COLOR_LETTERS[colorTerm[1]];
    if (!letter || !cardHasColor(card, letter)) return false;
    if (!colorTerm[2]) return true;
    return getCardTypeLineLower(card).includes(colorTerm[2]);
  }

  const parsedType = parseSimpleCardTypeFromText(normalizedTerm);
  if (parsedType) {
    return cardMatchesMoveZoneSingleTargetCriteria(card, { cardType: parsedType }, undefined, 0);
  }

  const typeLine = getCardTypeLineLower(card);
  const name = String(card?.name || card?.card?.name || '').trim().toLowerCase();
  return typeLine.includes(normalizedTerm) || name.includes(normalizedTerm);
}

export function resolveLookChooseManaValueLimit(
  state: GameState,
  playerId: PlayerID,
  selectorText: string,
  ctx?: OracleIRExecutionContext,
): number | null {
  const normalizedSelector = normalizeLookChooseManaValueSelector(selectorText);
  if (!normalizedSelector) return null;

  if (/with mana value less than or equal to the number of lands you control/i.test(normalizedSelector)) {
    const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
    return battlefield.filter((permanent: any) => {
      if (!permanent || String(permanent.controller || '') !== playerId) return false;
      return String(permanent.card?.type_line || '').toLowerCase().includes('land');
    }).length;
  }

  const manaValueMatch = normalizedSelector.match(/^(.+?)\s+with\s+mana\s+value\s+(x|\d+)\s+or\s+less$/i);
  if (!manaValueMatch) return null;
  const rawLimit = String(manaValueMatch[2] || '').trim().toLowerCase();
  if (rawLimit === 'x') {
    const xValue = Number(ctx?.xValue);
    return Number.isFinite(xValue) ? Math.max(0, xValue | 0) : null;
  }
  const parsed = Number.parseInt(rawLimit, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function cardMatchesLookChooseSelector(
  card: any,
  selectorText: string,
  manaValueLimitOverride?: number | null,
  chosenCreatureType?: string,
  chosenCardName?: string,
): boolean {
  const normalizedSelector = normalizeLookChooseManaValueSelector(selectorText);
  if (!normalizedSelector) return false;
  if (/^(?:(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+|any) of )?(?:them|those(?: cards?)?)$|^cards?$/i.test(normalizedSelector)) return true;
  if (/^(?:a\s+)?(?:cards?\s+)?with\s+the\s+chosen\s+name$/i.test(normalizedSelector)) {
    const wanted = String(chosenCardName || '').trim().toLowerCase();
    if (!wanted) return false;
    const cardName = String(card?.name || card?.card?.name || '').trim().toLowerCase();
    return Boolean(cardName && cardName === wanted);
  }

  const structuredCriteria = parseMoveZoneSingleTargetCriteria(normalizedSelector);
  if (structuredCriteria?.usesChosenCreatureType) {
    const chosenType = String(chosenCreatureType || '').trim();
    if (!chosenType) return false;
    return cardMatchesMoveZoneSingleTargetCriteria(card, {
      ...structuredCriteria,
      creatureTypesAnyOf: [chosenType],
    });
  }

  if (structuredCriteria?.requiresHistoric) {
    return cardMatchesMoveZoneSingleTargetCriteria(card, structuredCriteria, undefined, 0);
  }

  const powerOrLess = normalizedSelector.match(/^(.+?)\s+with\s+power\s+(\d+)\s+or\s+less$/i);
  if (powerOrLess) {
    const limit = Number(powerOrLess[2]);
    const power = Number(card?.power ?? card?.card?.power);
    if (!Number.isFinite(power) || power > limit) return false;
    return cardMatchesLookChooseSelector(
      card,
      String(powerOrLess[1] || '').trim(),
      manaValueLimitOverride,
      chosenCreatureType,
      chosenCardName,
    );
  }

  const manaValueMatch = normalizedSelector.match(/^(.+?)\s+with\s+mana\s+value\s+(x|\d+)\s+or\s+less$/i);
  const selectorWithoutManaLimit = manaValueMatch
    ? String(manaValueMatch[1] || '').trim()
    : normalizedSelector.replace(/\s+with\s+mana\s+value\s+less than or equal to the number of lands you control$/i, '').trim();
  const manaValueLimit = manaValueLimitOverride !== undefined
    ? manaValueLimitOverride
    : (manaValueMatch ? Number.parseInt(String(manaValueMatch[2] || ''), 10) : null);
  if (manaValueLimit !== null && (!Number.isFinite(manaValueLimit) || Number(getCardManaValue(card) ?? 0) > manaValueLimit)) {
    return false;
  }

  const terms = splitLookChooseSelectorTerms(selectorWithoutManaLimit);
  if (terms.length === 0) return false;

  const negativeTerms = terms
    .map(term => {
      const match = term.match(/^non-?(.+)$/i);
      return match ? String(match[1] || '').trim().toLowerCase() : null;
    })
    .filter((term): term is string => Boolean(term));
  const positiveTerms = terms.filter(term => !/^non-?/i.test(term));

  if (negativeTerms.some(term => cardMatchesLookChooseTerm(card, term))) {
    return false;
  }

  if (positiveTerms.length === 0) {
    return true;
  }

  return positiveTerms.some(term => cardMatchesLookChooseTerm(card, term));
}

