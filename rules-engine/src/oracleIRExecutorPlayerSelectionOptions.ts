// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: buildSearchLibrarySelectionOptions, move-zone selection helpers,
// buildMoveZoneSelectionOptions, buildPlayerChoiceAmongThemSelectionOptions,
// getChosenObjectIds.
// Public entries: buildSearchLibrarySelectionOptions, buildMoveZoneSelectionOptions,
// buildPlayerChoiceAmongThemSelectionOptions, getChosenObjectIds.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayerLibraryCardsForSearch } from './oracleIRExecutorLibrarySearchCardUtils';
import {
  collectRevealedThisWayCardsLedgerFirst,
  resolveAntecedentContextualCards,
  resolveAntecedentMilledCards,
} from './oracleIRLedgerCardAccess';
import {
  buildLookChooseLibrarySearchFilter,
  parseLookChooseSelectionLimits,
} from './oracleIRExecutorPlayerLookChooseLimits';
import { cardMatchesLookChooseSelector } from './oracleIRExecutorPlayerLookChooseSelector';
import { parseChoosesFromAmongThemTypeListClause } from './oracleIRParserChoosesFromAmongThem';
import { collectOpponentChoosesTwoMatches } from './oracleIRExecutorOpponentChoosesTwoOfSearched';
import {
  getSearchLibraryMatches,
  isOptionalSearchLibraryStep,
  resolveSearchLibraryMaxResults,
} from './oracleIRExecutorPlayerSearchLibraryMatches';
import { normalizeOracleText, resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { getCurrentTurnNumber, readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess.js';
import {
  graveyardThisTurnCriteriaFromQualifier,
  stripPutIntoGraveyardThisTurnQualifier,
} from './oracleIRExecutorZoneOpsSingleTargetMatchers.js';
import { parseMoveZoneTypedCardsRevealedThisWay } from './oracleIRExecutorZoneOpsThisWayParsers';
import {
  cardMatchesMoveZoneSingleTargetCriteria,
  cardMatchesType,
  findCardsExiledWithSource,
  parseMoveZoneAnyNumberCardsFromYourHand,
  parseMoveZoneCreatureCardExiledWithSource,
  parseMoveZoneAnyNumberTypedFromYourHand,
  parseMoveZoneSingleTargetCriteria,
  parseMoveZoneTypedCardFromYourHand,
  parseMoveZoneUpToTargetCountFromYourHand,
} from './oracleIRExecutorZoneOps';

export function buildSearchLibrarySelectionOptions(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'search_library' }>,
  ctx: OracleIRExecutionContext,
): {
  playerId: PlayerID;
  matches: any[];
  maxResults: number;
  minSelections: number;
  maxSelections: number;
  destination: string;
} | null {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length !== 1) return null;

  const playerId = players[0];
  const player = state.players.find((entry) => entry.id === playerId) as any;
  if (!player) return null;

  const gifts = (step as { opponentChoosesTwo?: { maxResults?: number; chosenTo?: string } }).opponentChoosesTwo;
  if (gifts) {
    const matches = collectOpponentChoosesTwoMatches(state, step, ctx);
    if (matches.length === 0) return null;
    const maxResults = Math.max(1, Number(gifts.maxResults) || 4);
    return {
      playerId,
      matches,
      maxResults,
      minSelections: 0,
      maxSelections: Math.min(maxResults, matches.length),
      destination: String(gifts.chosenTo || 'hand'),
    };
  }

  const library = resolvePlayerLibraryCardsForSearch(state, playerId, player);
  const matches = getSearchLibraryMatches(library, step, state, ctx, playerId);
  if (!matches || matches.length === 0) return null;

  const isAnyNumber = step.maxResults === 'any_number';
  const maxResults = isAnyNumber
    ? matches.length
    : resolveSearchLibraryMaxResults(state, step, ctx);
  if (maxResults <= 0) return null;
  const isOptional = isOptionalSearchLibraryStep(step);
  // Always surface a LIBRARY_SEARCH choice for mandatory tutors — even when only one
  // card matches — so server queue bridges (Celestial X-search, etc.) stay on the IR path
  // instead of auto-applying and skipping the resolution UI.

  return {
    playerId,
    matches,
    maxResults,
    minSelections: isOptional || isAnyNumber ? 0 : 1,
    maxSelections: isAnyNumber ? matches.length : (isOptional ? Math.min(maxResults, matches.length) : maxResults),
    destination: String(step.destination || 'hand'),
  };
}

function resolveMoveZoneSelectionPool(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
  playerId: PlayerID,
): any[] {
  const whatText = String((step.what as any)?.text || (step.what as any)?.raw || '').trim();
  const raw = String(step.raw || '').trim();
  const combined = `${whatText} ${raw}`.toLowerCase();
  const player = state.players.find((entry) => entry.id === playerId) as any;

  // UI40: 'a creature card exiled with it' (Assimilation Assessor / Borg Cube) picks from the source's linked exile.
  if (/\bexiled with (?:it|this)\b/i.test(whatText)) {
    const sourceId = String(ctx.sourceId || '').trim();
    return sourceId ? findCardsExiledWithSource(state, sourceId, { cardType: 'any' } as any).map((m) => m.card) : [];
  }
  // UI40: 'one of the creature cards revealed this way' (Gift of Perfection) picks from the reveal ledger.
  if (/^one of the .*\brevealed this way$/i.test(whatText)) {
    return [...(collectRevealedThisWayCardsLedgerFirst(ctx, step) as any[])];
  }
  if (/milled this way|among the cards milled/i.test(combined)) {
    return [...(resolveAntecedentMilledCards(ctx) as any[])];
  }
  if (/this card/i.test(whatText) && /graveyard/i.test(combined)) {
    const sourceId = String(ctx.sourceId || '').trim();
    const graveyard = Array.isArray(player?.graveyard) ? player.graveyard : [];
    return graveyard.filter((card: any) => String(card?.id || '').trim() === sourceId);
  }
  const graveyard = readPlayerZoneCards(state, playerId, player, 'graveyard');
  const hand = readPlayerZoneCards(state, playerId, player, 'hand');

  if (/from your graveyard|from the graveyard|from their graveyard|from (?:target|that) (?:player|opponent)'s graveyard/i.test(combined)) {
    return [...graveyard];
  }
  if (/from your hand/i.test(combined) && !/from among them/i.test(combined)) {
    return [...hand];
  }
  if (/\bgraveyard\b/i.test(combined) && !/to your hand|into your hand|onto the battlefield/i.test(combined)) {
    return [...graveyard];
  }
  if (
    /from among|among them|those cards|those creature cards|one of those cards|the rest/i.test(combined)
  ) {
    const contextual = resolveAntecedentContextualCards(ctx) as any[];
    if (contextual.length > 0) return [...contextual];
    return [...(collectRevealedThisWayCardsLedgerFirst(ctx, step) as any[])];
  }
  if (/from your hand/i.test(combined)) {
    return [...hand];
  }
  return [];
}

function normalizeMoveZoneWhatCriteriaText(whatText: string): string {
  return normalizeOracleText(
    String(whatText || '')
      .replace(/\s+from (?:your|their|his or her|(?:target|that) (?:player|opponent)'s|a) graveyard$/i, '')
      .replace(/\s+from among the cards milled this way$/i, '')
      .replace(/\s+from among the milled cards$/i, '')
      .replace(/\s+from among them$/i, '')
      .replace(/^those creature cards$/i, 'creature cards')
      .replace(/^those cards$/i, 'cards')
      .replace(/^one of those cards$/i, 'a card')
      .replace(/^a permanent card from among the cards milled this way$/i, 'a permanent card')
      .replace(/^a permanent card from your hand$/i, 'a permanent card')
      // Origin phrases are zones, not card criteria ("a card from your hand", "... from your hand face down").
      .replace(/\s+from (?:your|their|his or her) hand(?: face down)?$/i, '')
      // "... that was put there (from the battlefield) this turn" is a graveyard-history qualifier, not a type.
      .replace(/\s+that (?:was|were) put there(?: from (?:the battlefield|anywhere|your library|a library))? this turn$/i, ''),
  );
}

function parseWordCountForSelectionLimits(raw: string): number | null {
  const normalized = String(raw || '').trim().toLowerCase();
  const asNumber = Number.parseInt(normalized, 10);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const words: Record<string, number> = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  };
  return words[normalized] ?? null;
}

function filterMoveZoneSelectionCandidates(
  pool: readonly any[],
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx?: OracleIRExecutionContext,
): any[] {
  const whatText = String((step.what as any)?.text || (step.what as any)?.raw || '').trim();
  const raw = String(step.raw || '').trim();
  const combined = `${whatText} ${raw}`.toLowerCase();

  if (/^the rest/i.test(whatText)) {
    return [];
  }
  const linkedCreature = parseMoveZoneCreatureCardExiledWithSource({ kind: 'raw', text: whatText });
  if (linkedCreature) return pool.filter((card) => cardMatchesType(card, linkedCreature.cardType));
  const oneOfRevealed = parseMoveZoneTypedCardsRevealedThisWay({ kind: 'raw', text: whatText });
  if (oneOfRevealed?.chooseOne) return pool.filter((card) => cardMatchesMoveZoneSingleTargetCriteria(card as any, oneOfRevealed));

  const anyNumberTypedFromHand = parseMoveZoneAnyNumberTypedFromYourHand({ kind: 'raw', text: whatText });
  if (anyNumberTypedFromHand) {
    return pool.filter((card) => cardMatchesType(card, anyNumberTypedFromHand.cardType));
  }
  const anyNumberCardsFromHand = parseMoveZoneAnyNumberCardsFromYourHand({ kind: 'raw', text: whatText });
  if (anyNumberCardsFromHand) {
    return pool.filter((card) => cardMatchesType(card, anyNumberCardsFromHand.cardType));
  }
  const upToFromHand = parseMoveZoneUpToTargetCountFromYourHand({ kind: 'raw', text: whatText });
  if (upToFromHand) {
    return pool.filter((card) => cardMatchesMoveZoneSingleTargetCriteria(card, upToFromHand.criteria));
  }

  const typedFromHand = parseMoveZoneTypedCardFromYourHand({ kind: 'raw', text: whatText });
  if (typedFromHand) {
    let resolvedCriteria = typedFromHand;
    if (resolvedCriteria.usesChosenCreatureType) {
      const chosenType = String(ctx?.selectorContext?.chosenCreatureType || '').trim();
      if (chosenType) {
        resolvedCriteria = { ...resolvedCriteria, creatureTypesAnyOf: [chosenType] };
      }
    }
    if (resolvedCriteria.manaValueLte === -1) {
      resolvedCriteria = { ...resolvedCriteria, manaValueLte: Math.max(0, Number(ctx?.xValue ?? (ctx as any)?.referenceAmount ?? 0)) };
    }
    return pool.filter((card) => cardMatchesMoveZoneSingleTargetCriteria(card, resolvedCriteria));
  }

  const normalizedCriteria = normalizeMoveZoneWhatCriteriaText(whatText);
  const upToTyped = normalizedCriteria.match(/^up to [a-z0-9]+ (.+?) cards?$/i);
  if (upToTyped) {
    const selectorLabel = String(upToTyped[1] || '').trim();
    if (selectorLabel) {
      const typed = pool.filter((card) => cardMatchesLookChooseSelector(card, `${selectorLabel} card`));
      if (typed.length > 0 || selectorLabel.length > 0) return typed;
    }
  }
  const structured = parseMoveZoneSingleTargetCriteria(
    normalizedCriteria.replace(/^(?:a|an)\s+/i, ''),
  );
  if (structured) {
    let resolvedCriteria = structured;
    if (resolvedCriteria.usesChosenCreatureType) {
      const chosenType = String(ctx?.selectorContext?.chosenCreatureType || '').trim();
      if (chosenType) {
        resolvedCriteria = { ...resolvedCriteria, creatureTypesAnyOf: [chosenType] };
      }
    }
    return pool.filter((card) => cardMatchesMoveZoneSingleTargetCriteria(card, resolvedCriteria));
  }
  const articleCriteria = normalizedCriteria.match(/^(?:a|an)\s+(.+)$/i);
  if (articleCriteria) {
    const articleLabel = String(articleCriteria[1] || '')
      .replace(/\s+from (?:your|their|his or her|(?:target|that) (?:player|opponent)'s|a) graveyard$/i, '')
      .replace(/\s+from among the cards milled this way$/i, '')
      .trim();
    const articleFiltered = pool.filter((card) => cardMatchesLookChooseSelector(card, articleLabel));
    if (articleFiltered.length > 0) return articleFiltered;
  }
  if (/creature card and\/or a land card|creature cards|permanent card|one of those cards/i.test(combined)) {
    const selectorText = whatText
      .replace(/^those creature cards$/i, 'creature cards')
      .replace(/^one of those cards$/i, 'a card')
      .replace(/^a permanent card/i, 'permanent card');
    return pool.filter((card) => cardMatchesLookChooseSelector(card, selectorText));
  }
  return [...pool];
}

function resolveMoveZoneSelectionLimits(
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  candidateCount: number,
): { readonly minSelections: number; readonly maxSelections: number } {
  const rawWhat = String((step.what as any)?.text || (step.what as any)?.raw || '').trim();
  const whatText = normalizeMoveZoneWhatCriteriaText(rawWhat);
  const optional = step.optional === true || /^you may\b/i.test(String(step.raw || ''));
  if (/^the rest/i.test(whatText)) {
    return { minSelections: 0, maxSelections: 0 };
  }
  if (/^any number of /i.test(rawWhat) || /^any number of /i.test(whatText)) {
    return { minSelections: 0, maxSelections: candidateCount };
  }
  const upToFromHand = parseMoveZoneUpToTargetCountFromYourHand({ kind: 'raw', text: rawWhat });
  if (upToFromHand && !upToFromHand.useXValue && !upToFromHand.useReferenceAmount) {
    return { minSelections: 0, maxSelections: Math.min(upToFromHand.maxCount, candidateCount) };
  }
  // "up to two artifact cards from among them" (Transwarp Hub / Ainok Wayfarer family)
  const upToAmong = rawWhat.match(/^up to ([a-z0-9]+) (.+?) cards?(?: from among .+)?$/i)
    || whatText.match(/^up to ([a-z0-9]+) (.+?) cards?$/i);
  if (upToAmong) {
    const maxCount = parseWordCountForSelectionLimits(String(upToAmong[1] || ''));
    if (maxCount != null && maxCount > 0) {
      return { minSelections: 0, maxSelections: Math.min(maxCount, candidateCount) };
    }
  }
  if (/^those cards$|^those creature cards$/i.test(whatText)) {
    return {
      minSelections: optional ? 0 : Math.min(1, candidateCount),
      maxSelections: Math.max(optional ? 0 : 1, candidateCount),
    };
  }
  const graveyardPhraseStripped = whatText
    .replace(/\s+from (?:your|their|his or her|(?:target|that) (?:player|opponent)'s|a) graveyard$/i, '')
    .trim();
  // "target creature card ..." / "another creature card ..." choose one card (plural "cards" stays open).
  if (/^(?:target|another|other)\s+(?:(?!\bcards\b).)*\bcard\b/i.test(graveyardPhraseStripped)) {
    return { minSelections: optional ? 0 : Math.min(1, candidateCount), maxSelections: Math.min(1, candidateCount) };
  }
  if (/^(?:a|an|one)\s+cards?$/i.test(graveyardPhraseStripped)) {
    return { minSelections: optional ? 0 : Math.min(1, candidateCount), maxSelections: Math.min(1, candidateCount) };
  }
  if (/^one of those cards$/i.test(whatText) || /^a .+ card$/i.test(whatText) || /^a .+ card$/i.test(graveyardPhraseStripped) || /^up to one/i.test(whatText) || /^a .+ card exiled with (?:it|this)\b/i.test(rawWhat) || /^one of the .+ revealed this way$/i.test(rawWhat)) {
    return { minSelections: optional ? 0 : Math.min(1, candidateCount), maxSelections: Math.min(1, candidateCount) };
  }
  return {
    minSelections: optional ? 0 : Math.min(1, candidateCount),
    maxSelections: Math.max(optional ? 0 : 1, candidateCount),
  };
}

function collectOpponentGraveyardCards(state: GameState, controllerId: string): any[] {
  const controller = String(controllerId || '').trim();
  const cards: any[] = [];
  for (const player of state.players || []) {
    const id = String((player as any)?.id || '').trim();
    if (!id || id === controller) continue;
    for (const card of readPlayerZoneCards(state, id as PlayerID, player, 'graveyard')) {
      cards.push({
        ...(card as any),
        zoneOwnerId: String((card as any)?.zoneOwnerId || (card as any)?.ownerId || id),
      });
    }
  }
  return cards;
}

export function buildMoveZoneSelectionOptions(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
): {
  readonly playerId: PlayerID;
  readonly availableCards: readonly any[];
  readonly selectableCardIds: readonly string[];
  readonly minSelections: number;
  readonly maxSelections: number;
  readonly destination: string;
  readonly shuffleAfter: boolean;
  readonly remainderDestination: 'bottom' | 'graveyard' | 'shuffle' | 'top' | 'none';
  readonly remainderRandomOrder: boolean;
  readonly remainderPlayerChoosesOrder: boolean;
  readonly filter: ReturnType<typeof buildLookChooseLibrarySearchFilter>;
  readonly optional: boolean;
  readonly searchZone: 'hand' | 'graveyard' | 'library' | 'exile';
} | null {
  const players = resolvePlayers(state, (step as any).who || { kind: 'you' }, ctx);
  const whatTextForOwner = String((step.what as any)?.text || (step.what as any)?.raw || '').toLowerCase();
  const rawForOwner = String(step.raw || '').toLowerCase();
  const asksForTargetGraveyard = /from (?:target|that) (?:player|opponent)'s graveyard/.test(whatTextForOwner)
    || (/^target (?:player|opponent)\s+exiles?\b/.test(rawForOwner) && /from their graveyard/.test(rawForOwner));
  const targetOwner = asksForTargetGraveyard
    ? String(
      ctx.targetPlayerId
      || ctx.selectorContext?.targetPlayerId
      || ctx.selectorContext?.targetOpponentId
      || (ctx as { targetOpponentId?: string }).targetOpponentId
      || '',
    ).trim()
    : '';
  const playerId = (targetOwner || players[0] || ctx.controllerId) as PlayerID;
  // "from an opponent's graveyard" with no bound opponent is not the caster's graveyard.
  // Offering those cards makes the answer illegal and the same prompt queues again.
  const opponentGraveyardUnbound = !targetOwner
    && /from (?:an|target|that) opponent's graveyard/.test(`${whatTextForOwner} ${rawForOwner}`);
  const pool = opponentGraveyardUnbound
    ? collectOpponentGraveyardCards(state, String(ctx.controllerId || playerId))
    : resolveMoveZoneSelectionPool(state, step, ctx, playerId);
  if (pool.length === 0) return null;

  const candidates = filterGraveyardThisTurnCandidates(filterMoveZoneSelectionCandidates(pool, step, ctx), step, state);
  const optional = step.optional === true || /^you may\b/i.test(String(step.raw || ''));
  if (candidates.length === 0 && !optional) return null;

  const limits = resolveMoveZoneSelectionLimits(step, candidates.length);
  if (limits.maxSelections <= 0 && !optional) return null;

  const whatText = String((step.what as any)?.text || (step.what as any)?.raw || '').trim();
  const raw = String(step.raw || '').trim();
  const combined = `${whatText} ${raw}`;
  const toRaw = String(step.toRaw || step.raw || '').toLowerCase();
  const fromHand = /from your hand/i.test(combined);
  const fromGraveyard = /from your graveyard|from a graveyard|from graveyards|from their graveyard|from (?:target|that) (?:player|opponent)'s graveyard/i.test(combined);
  const fromAmongMilled = /milled this way|among the cards milled|among the milled cards|from among them/i.test(combined);
  const destination =
    step.to === 'battlefield'
      ? 'battlefield'
      : step.to === 'graveyard'
        ? 'graveyard'
        : step.to === 'exile'
          ? 'exile'
          : step.to === 'library' && /shuffle/i.test(toRaw)
            ? 'shuffle'
            : 'hand';
  const remainderDestination: 'bottom' | 'graveyard' | 'shuffle' | 'top' | 'none' =
    /shuffle.*(rest|revealed)/i.test(toRaw)
      ? 'shuffle'
      : /bottom/i.test(toRaw)
        ? 'bottom'
        : fromHand
          ? 'none'
          : 'bottom';
  const criteriaForFilter = normalizeMoveZoneWhatCriteriaText(whatText);

  return {
    playerId,
    availableCards: (fromHand || fromGraveyard || fromAmongMilled || /\bexiled with (?:it|this)\b/i.test(whatText)) && candidates.length > 0 ? candidates : pool,
    selectableCardIds: candidates
      .map((card) => String(card?.id || '').trim())
      .filter(Boolean),
    minSelections: limits.minSelections,
    maxSelections: limits.maxSelections,
    destination,
    shuffleAfter: destination === 'shuffle',
    remainderDestination,
    remainderRandomOrder: /random order/i.test(toRaw),
    remainderPlayerChoosesOrder: /any order/i.test(toRaw),
    filter: buildLookChooseLibrarySearchFilter(criteriaForFilter),
    optional,
    // Milled "from among them" cards live in the graveyard after the mill step.
    searchZone: fromHand
      ? 'hand'
      : (fromGraveyard || fromAmongMilled)
        ? 'graveyard'
        : /\bexiled with (?:it|this)\b/i.test(whatText)
          ? 'exile'
          : 'library',
  };
}

export function buildPlayerChoiceAmongThemSelectionOptions(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'player_choice' }>,
  ctx: OracleIRExecutionContext,
): {
  readonly playerId: PlayerID;
  readonly availableCards: readonly any[];
  readonly selectableCardIds: readonly string[];
  readonly minSelections: number;
  readonly maxSelections: number;
  readonly filter: ReturnType<typeof buildLookChooseLibrarySearchFilter>;
} | null {
  const raw = String(step.raw || '').trim();
  if (!/\bfrom among them\b/i.test(raw)) return null;

  const typeList = parseChoosesFromAmongThemTypeListClause(raw);
  if (typeList) {
    let pool = resolveAntecedentContextualCards(ctx) as any[];
    if (pool.length === 0) {
      const controllerId = String(ctx.controllerId || '').trim();
      const player = (state.players || []).find((entry: any) => String(entry?.id || '').trim() === controllerId);
      pool = readPlayerZoneCards(state, controllerId, player as any, 'library') as any[];
    }
    if (pool.length === 0) return null;
    const selectable = pool.filter((card) =>
      typeList.typePhrases.some((phrase) => cardMatchesLookChooseSelector(card, phrase)),
    );
    if (selectable.length === 0) return null;
    const chooserIds = step.who ? resolvePlayers(state, step.who, ctx) : [ctx.controllerId];
    const playerId = (String(chooserIds[0] || ctx.controllerId).trim() || ctx.controllerId) as PlayerID;
    return {
      playerId,
      availableCards: pool,
      selectableCardIds: selectable.map((card) => String(card?.id || '').trim()).filter(Boolean),
      minSelections: typeList.typePhrases.length,
      maxSelections: typeList.typePhrases.length,
      filter: buildLookChooseLibrarySearchFilter(typeList.typePhrases.join(' or ')),
    };
  }

  const pool = resolveAntecedentContextualCards(ctx) as any[];
  if (pool.length === 0) return null;

  const selectorMatch = raw.match(/^choose\s+(.+?)\s+from among them\.?$/i);
  const selectorText = String(selectorMatch?.[1] || 'a card').trim();
  const selectable = pool.filter((card) => cardMatchesLookChooseSelector(card, selectorText));
  if (selectable.length === 0) return null;

  const limits = parseLookChooseSelectionLimits(selectorText, step.optional === true);
  return {
    playerId: ctx.controllerId as PlayerID,
    availableCards: pool,
    selectableCardIds: selectable.map((card) => String(card?.id || '').trim()).filter(Boolean),
    minSelections: limits.minSelections,
    maxSelections: Math.min(limits.maxSelections, selectable.length),
    filter: buildLookChooseLibrarySearchFilter(selectorText),
  };
}

export function getChosenObjectIds(ctx: OracleIRExecutionContext): readonly string[] {
  const chosen = Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : [];
  const direct = [ctx.targetCreatureId, ctx.targetPermanentId];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [...chosen, ...direct]) {
    const normalized = String(candidate || '').trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    ids.push(normalized);
  }
  return ids;
}
/**
 * "... that was put there (from the battlefield) this turn" (Lobelia Sackville-Baggins, Abyssal Harvester):
 * offer only cards that entered a graveyard this turn, so an illegal pick cannot re-queue the same prompt.
 */
function filterGraveyardThisTurnCandidates(
  candidates: any[],
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  state: GameState,
): any[] {
  const whatText = String((step.what as any)?.text || (step.what as any)?.raw || '').trim();
  const qualifier = stripPutIntoGraveyardThisTurnQualifier(whatText);
  if (!qualifier.putIntoGraveyardThisTurn) return candidates;
  const criteria = { cardType: 'any', ...graveyardThisTurnCriteriaFromQualifier(qualifier) } as any;
  const turn = getCurrentTurnNumber(state);
  return candidates.filter((card) => cardMatchesMoveZoneSingleTargetCriteria(card, criteria, undefined, turn));
}
