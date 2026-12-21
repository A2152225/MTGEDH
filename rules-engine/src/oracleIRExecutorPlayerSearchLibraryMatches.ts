// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: findCardByIdAcrossState, getSearchLibraryMatches,
// resolveSearchLibraryMaxResults, isOptionalSearchLibraryStep.
// Public entries: getSearchLibraryMatches, resolveSearchLibraryMaxResults,
// isOptionalSearchLibraryStep.

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { tryMatchSearchCardsThatCouldEnchant } from './oracleIRExecutorSearchCardsThatCouldEnchant';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';
import {
  getCardManaValue,
  normalizeOracleText,
} from './oracleIRExecutorPlayerUtils';
import {
  cardIsBasicLandForLibrarySearch,
  cardIsLandTypeForLibrarySearch,
  parseBasicLandLibrarySearchCriteria,
  parseLandTypeLibrarySearchCriteria,
  withLibrarySearchFrontFace,
} from './oracleIRExecutorLibrarySearchCardUtils';
import {
  cardMatchesMoveZoneSingleTargetCriteria,
  parseMoveZoneSingleTargetCriteria,
} from './oracleIRExecutorZoneOps';

export function findCardByIdAcrossState(state: GameState, sourceId: string): any | null {
  const normalizedSourceId = String(sourceId || '').trim();
  if (!normalizedSourceId) return null;

  for (const permanent of Array.isArray(state.battlefield) ? state.battlefield : []) {
    if (String((permanent as any)?.id || '').trim() === normalizedSourceId) {
      return (permanent as any)?.card || permanent;
    }
    if (String((permanent as any)?.card?.id || '').trim() === normalizedSourceId) {
      return (permanent as any)?.card || permanent;
    }
  }

  for (const player of state.players as any[]) {
    for (const zoneName of ['hand', 'graveyard', 'library', 'exile']) {
      const zone = Array.isArray(player?.[zoneName]) ? player[zoneName] : [];
      const found = zone.find((card: any) => String(card?.id || card?.cardId || '').trim() === normalizedSourceId);
      if (found) return found;
    }
  }

  return null;
}

function sameNameCardsForPermanents(libraryCards: readonly any[], permanents: readonly any[]): any[] {
  const byName = new Map<string, any[]>();
  for (const card of libraryCards) {
    const name = normalizeOracleText(String(card?.name || ''));
    if (!name) continue;
    const pile = byName.get(name);
    if (pile) pile.push(card);
    else byName.set(name, [card]);
  }
  const chosen: any[] = [];
  for (const permanent of permanents) {
    const name = normalizeOracleText(String(permanent?.card?.name || permanent?.name || ''));
    const pile = byName.get(name);
    const card = pile?.shift();
    if (card) chosen.push(card);
  }
  return chosen;
}

function permanentsMatchingSameNameFilter(state: GameState, ownerId: string, filter: string): any[] {
  const wantTapped = /\btapped\b/.test(filter) && !/\buntapped\b/.test(filter);
  const wantUntapped = /\buntapped\b/.test(filter);
  const wantNonland = /\bnonland\b/.test(filter);
  const typeWord = String(filter.match(/\b(artifact|creature|enchantment|planeswalker|battle|land)\b/)?.[1] || '');
  return ((state.battlefield || []) as any[]).filter((permanent) => {
    const controller = String(permanent?.controller || permanent?.controllerId || '').trim();
    if (!ownerId || controller !== ownerId) return false;
    if (wantTapped && permanent?.tapped !== true) return false;
    if (wantUntapped && permanent?.tapped === true) return false;
    const typeLine = normalizeOracleText(String(permanent?.card?.type_line || permanent?.type_line || ''));
    if (wantNonland && /\bland\b/.test(typeLine)) return false;
    if (typeWord && typeWord !== 'land' && !typeLine.includes(typeWord)) return false;
    if (typeWord === 'land' && !/\bland\b/.test(typeLine)) return false;
    return true;
  });
}

export function getSearchLibraryMatches(
  library: readonly any[],
  step: Extract<OracleEffectStep, { kind: 'search_library' }>,
  state: GameState,
  ctx: OracleIRExecutionContext,
  libraryOwnerId?: string,
): any[] | null {
  const cards = Array.isArray(library) ? library.map(withLibrarySearchFrontFace) : [];

  if (step.criteria.kind === 'same_mana_value_as_source') {
    const criteria = step.criteria;
    const sourceCard = findCardByIdAcrossState(state, String(ctx.sourceId || '').trim());
    const sourceManaValue = getCardManaValue(sourceCard);
    if (sourceManaValue === null) return null;
    return cards.filter(card => {
      if (getCardManaValue(card) !== sourceManaValue) return false;
      if (criteria.requiredCardType === 'creature') {
        return /\bcreature\b/i.test(String(card?.type_line || ''));
      }
      return true;
    });
  }

  const criteria = step.criteria;
  if (criteria.kind === 'mana_value') {
    return cards.filter(card => getCardManaValue(card) === criteria.value);
  }

  const normalizedText = normalizeOracleText(criteria.text);
  const couldEnchant = tryMatchSearchCardsThatCouldEnchant(cards, normalizedText, state, ctx);
  if (couldEnchant) return couldEnchant;
  if (
    !normalizedText
    || normalizedText === 'card'
    || normalizedText === 'cards'
    || normalizedText === 'a card'
    || normalizedText === 'any card'
  ) return cards;

  const typeListText = normalizedText.replace(/\s+cards?$/i, '').trim();
  const typeList = typeListText.split(/\s*,\s*|\s+or\s+/i).map((part) => part.trim()).filter(Boolean);
  if (
    typeList.length > 1
    && typeList.every((part) => /^(?:artifact|creature|enchantment|land|instant|sorcery|planeswalker|battle)$/i.test(part))
  ) {
    return cards.filter((card) => {
      const typeLine = normalizeOracleText(String(card?.type_line || ''));
      return typeList.some((part) => typeLine.includes(part.toLowerCase()));
    });
  }

  const sameNameEachPermanent = normalizedText.match(
    /^one card with the same name as each of (\d+) permanents you control$/,
  );
  if (sameNameEachPermanent) {
    const limit = Math.max(0, Number(sameNameEachPermanent[1]) || 0);
    const controllerId = String(ctx.controllerId || '').trim();
    const permanents = ((state.battlefield || []) as any[]).filter((permanent) => {
      const controller = String(permanent?.controller || permanent?.controllerId || '').trim();
      return controllerId !== '' && controller === controllerId;
    });
    return sameNameCardsForPermanents(cards, permanents).slice(0, limit);
  }

  const eachOpponentPermanent = normalizedText.match(
    /^one card with the same name as each (.+) target opponent controls$/,
  );
  if (eachOpponentPermanent) {
    const ownerId = String(
      libraryOwnerId
      || ctx.selectorContext?.targetOpponentId
      || ctx.targetOpponentId
      || ctx.selectorContext?.targetPlayerId
      || ctx.targetPlayerId
      || '',
    ).trim();
    const permanents = permanentsMatchingSameNameFilter(
      state,
      ownerId,
      String(eachOpponentPermanent[1] || ''),
    );
    return sameNameCardsForPermanents(cards, permanents);
  }

  const basicLandSearch = parseBasicLandLibrarySearchCriteria(normalizedText);
  if (basicLandSearch) {
    return cards.filter((card) => cardIsBasicLandForLibrarySearch(card, basicLandSearch.requiredBasicType));
  }

  const landTypeSearch = parseLandTypeLibrarySearchCriteria(normalizedText);
  if (landTypeSearch) {
    return cards.filter((card) => cardIsLandTypeForLibrarySearch(card, landTypeSearch.landType));
  }

  const structuredCriteria = parseMoveZoneSingleTargetCriteria(normalizedText);
  if (structuredCriteria) {
    let resolvedCriteria = structuredCriteria;
    if (resolvedCriteria.manaValueLte === -1) {
      const x = Math.max(0, Number(ctx.xValue ?? ctx.referenceAmount ?? 0));
      resolvedCriteria = { ...resolvedCriteria, manaValueLte: x };
    }
    if (resolvedCriteria.usesChosenCreatureType) {
      const chosenType = String(ctx.selectorContext?.chosenCreatureType || '').trim();
      if (chosenType) {
        resolvedCriteria = { ...resolvedCriteria, creatureTypesAnyOf: [chosenType] };
      }
    }
    return cards.filter((card) => cardMatchesMoveZoneSingleTargetCriteria(card, resolvedCriteria));
  }

  const sameManaValueMatch = normalizedText.match(/^((?:[a-z' -]+?)\s+)?card with the same mana value as this(?: card)?$/i);
  if (sameManaValueMatch) {
    const sourceCard = findCardByIdAcrossState(state, String(ctx.sourceId || '').trim());
    const sourceManaValue = getCardManaValue(sourceCard);
    if (sourceManaValue === null) return null;

    const requiredCardType = String(sameManaValueMatch[1] || '').trim().toLowerCase();
    return cards.filter(card => {
      if (getCardManaValue(card) !== sourceManaValue) return false;
      if (!requiredCardType) return true;
      return normalizeOracleText(String(card?.type_line || '')).includes(requiredCardType);
    });
  }

  const basicLandCriteria = normalizedText.match(/^basic ([a-z]+)(?:\s+cards?)?$/i);
  if (basicLandCriteria || normalizedText === 'basic land card' || normalizedText === 'basic land') {
    const requiredBasicType = basicLandCriteria ? String(basicLandCriteria[1] || '').trim().toLowerCase() : '';
    return cards.filter((card) => {
      const typeLine = normalizeOracleText(String(card?.type_line || ''));
      if (!/\bbasic\b.*\bland\b/i.test(typeLine)) return false;
      if (!requiredBasicType) return true;
      return typeLine.includes(requiredBasicType);
    });
  }

  return cards.filter(card => {
    const typeLine = normalizeOracleText(String(card?.type_line || ''));
    const name = normalizeOracleText(String(card?.name || ''));
    return typeLine.includes(normalizedText) || name === normalizedText;
  });
}

export function resolveSearchLibraryMaxResults(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'search_library' }>,
  ctx: OracleIRExecutionContext,
): number {
  if (step.maxResults === 'any_number') {
    return Number.MAX_SAFE_INTEGER;
  }
  if (typeof step.maxResults === 'number' && Number.isFinite(step.maxResults) && step.maxResults > 0) {
    return step.maxResults;
  }
  if (
    step.criteria.kind === 'raw'
    && /^one card with the same name as each (?!of \d)/i.test(normalizeOracleText(step.criteria.text))
  ) {
    return Number.MAX_SAFE_INTEGER;
  }

  const whereRaw = String(step.whereX?.raw || '').trim();
  if (whereRaw) {
    const evaluated = evaluateModifyPtWhereX(
      state,
      ctx.controllerId,
      `X is ${whereRaw}`,
      undefined,
      ctx,
    );
    if (evaluated !== null) return Math.max(0, evaluated);
  }

  const raw = String(step.raw || '');
  const whereMatch = raw.match(/where x is (.+?)(?:,\s*put\b|,\s*reveal\b|\s*$)/i);
  if (whereMatch) {
    const evaluated = evaluateModifyPtWhereX(
      state,
      ctx.controllerId,
      `X is ${String(whereMatch[1] || '').trim()}`,
      undefined,
      ctx,
    );
    if (evaluated !== null) return Math.max(0, evaluated);
  }

  return 1;
}

export function isOptionalSearchLibraryStep(step: Extract<OracleEffectStep, { kind: 'search_library' }>): boolean {
  if ((step as { optional?: boolean }).optional === true) return true;
  return /\bup to\b/i.test(String(step.raw || ''));
}

