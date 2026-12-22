/**
 * Reveal-until library scans for reference_amount quantities
 * ("until you reveal a land card", "until you reveal X creature cards, where X is …").
 *
 * Public: resolveRevealUntilReferenceAmountForPlayer
 */

import type { OracleQuantity } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { cardHasCreatureType, normalizeCreatureTypeWord } from '../../shared/src/creatureTypes';
import type { GameState, PlayerID } from '../../shared/src';
import { getCardTypeLineLower, normalizeOracleText } from './oracleIRExecutorPlayerCardInspect';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { cardMatchesHistoric } from './oracleIRExecutorZoneOpsCardTypeMatchers';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';

const REVEAL_UNTIL_CARD_TYPES = [
  'artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery',
] as const;

function cardTypeTokens(card: any): string[] {
  const typeLine = getCardTypeLineLower(card);
  return REVEAL_UNTIL_CARD_TYPES.filter((typeName) => typeLine.includes(typeName));
}

function referencedRevealUntilCard(ctx?: OracleIRExecutionContext): any | undefined {
  const pool = [
    ...(Array.isArray(ctx?.lastExiledCards) ? ctx.lastExiledCards : []),
    ...(Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : []),
  ];
  return pool.find(Boolean);
}

function cardMatchesRevealUntilCriterion(
  card: any,
  criterion: string,
  ctx?: OracleIRExecutionContext,
): boolean {
  const normalized = normalizeOracleText(criterion).replace(/^an?\s+/i, '').trim();
  const mvMatch = normalized.match(/^(.+?)\s+with mana value (\d+|x)(?:\s+(or greater|or more|or less|or fewer))?$/i);
  if (mvMatch) {
    const baseCriterion = String(mvMatch[1] || '').trim();
    const rawVal = String(mvMatch[2] || '').toLowerCase();
    const targetMv = rawVal === 'x' ? Number(ctx?.xValue) : Number.parseInt(rawVal, 10);
    const comp = String(mvMatch[3] || '').toLowerCase();
    if (!Number.isFinite(targetMv) || !cardMatchesRevealUntilCriterion(card, baseCriterion, ctx)) return false;
    const cardMv = Number(card?.manaValue ?? card?.cmc ?? card?.card?.cmc ?? 0);
    if (!Number.isFinite(cardMv)) return false;
    if (comp === 'or greater' || comp === 'or more') return cardMv >= targetMv;
    if (comp === 'or less' || comp === 'or fewer') return cardMv <= targetMv;
    return cardMv === targetMv;
  }
  if (/,|\bor\b/.test(normalized)) {
    const parts = normalized
      .split(/\s*,\s*(?:or\s+)?|\s+or\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      return parts.some((part) => cardMatchesRevealUntilCriterion(card, part, ctx));
    }
  }
  if (/doctor'?s companion/.test(normalized)) {
    const oracle = String(card?.oracle_text || card?.card?.oracle_text || '');
    return /doctor'?s companion/i.test(oracle);
  }
  if (/shares a card type with it/.test(normalized)) {
    const referenced = referencedRevealUntilCard(ctx);
    if (!referenced) return false;
    const wanted = new Set(cardTypeTokens(referenced));
    return cardTypeTokens(card).some((typeName) => wanted.has(typeName));
  }
  const typeLine = getCardTypeLineLower(card);
  if (!typeLine) return false;
  if (/^historic(?: permanent)?(?: card)?$/i.test(normalized)) {
    return cardMatchesHistoric(card) && !typeLine.includes('instant') && !typeLine.includes('sorcery');
  }
  if (normalized === 'nonland card') return !typeLine.includes('land');
  if (normalized === 'permanent card') {
    return !typeLine.includes('instant') && !typeLine.includes('sorcery');
  }
  if (normalized === 'land card') return typeLine.includes('land');
  if (/^creature card\b/i.test(normalized)) return typeLine.includes('creature');
  {
    const typedCreatureCard = normalized.match(/^([a-z][a-z'-]*) creature card$/i);
    const typedCreature = typedCreatureCard
      ? normalizeCreatureTypeWord(String(typedCreatureCard[1] || ''))
      : null;
    if (typedCreature) {
      return typeLine.includes('creature') && typeLine.includes(typedCreature);
    }
  }
  if (normalized.endsWith(' card')) {
    // "creature or planeswalker card" / "artifact, creature, or land card": any alternative matches.
    const alternatives = normalized
      .slice(0, -' card'.length)
      .split(/\s*,\s*(?:or\s+)?|\s+or\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (alternatives.length > 1) {
      return alternatives.some((alt) => cardMatchesRevealUntilCriterion(card, `${alt} card`, ctx));
    }
    const typeName = normalized.slice(0, -' card'.length).trim();
    return typeName ? typeLine.includes(typeName) : false;
  }
  return typeLine.includes(normalized);
}

function countControlledCreaturesOfChosenType(
  state: GameState,
  controllerId: PlayerID,
  chosenType: string,
): number {
  const normalizedType = String(chosenType || '').trim();
  if (!normalizedType) return 0;
  return ((state.battlefield || []) as any[]).filter((perm) => {
    if (String(perm?.controller || '').trim() !== controllerId) return false;
    const card = perm?.card || perm;
    const typeLine = getCardTypeLineLower(card);
    if (!typeLine.includes('creature')) return false;
    const oracleText = String(card?.oracle_text || '');
    return cardHasCreatureType(typeLine, oracleText, normalizedType);
  }).length;
}

function libraryCardMatchesChosenCreatureType(card: any, chosenType: string): boolean {
  const normalizedType = String(chosenType || '').trim();
  if (!normalizedType) return false;
  const typeLine = getCardTypeLineLower(card);
  if (!typeLine.includes('creature')) return false;
  const oracleText = String(card?.oracle_text || '');
  return cardHasCreatureType(typeLine, oracleText, normalizedType);
}

function countOpponents(state: GameState, controllerId: PlayerID): number {
  return Math.max(
    0,
    (state.players || []).filter((p) => String(p?.id || '').trim() && String(p.id) !== controllerId).length,
  );
}

function revealUntilMatchingCount(
  library: readonly any[],
  targetCount: number,
  matches: (card: any) => boolean,
): { readonly count: number; readonly cards: readonly any[] } {
  if (targetCount <= 0) return { count: 0, cards: [] };
  const revealedCards: any[] = [];
  let found = 0;
  for (let i = 0; i < library.length && found < targetCount; i += 1) {
    const card = library[i];
    revealedCards.push(card);
    if (matches(card)) found += 1;
  }
  return revealedCards.length > 0
    ? { count: revealedCards.length, cards: revealedCards }
    : { count: 0, cards: [] };
}

/**
 * Resolve "reveal until …" reference amounts into the contiguous top-of-library slice.
 */
export function resolveRevealUntilReferenceAmountForPlayer(
  state: GameState,
  playerId: PlayerID,
  qty: OracleQuantity,
  ctx?: OracleIRExecutionContext,
): { readonly count: number; readonly cards: readonly any[] } | null {
  if (qty.kind !== 'reference_amount' && qty.kind !== 'unknown') return null;
  const raw = normalizeOracleText(String((qty as any).raw || ''));

  if (
    /^until you reveal x creature cards of the chosen type(?:,\s*where x is the number of creatures you control of that type)?$/i.test(
      raw,
    )
  ) {
    const chosenType = String(ctx?.selectorContext?.chosenCreatureType || '').trim();
    if (!chosenType) return null;
    const targetCount = countControlledCreaturesOfChosenType(
      state,
      ctx?.controllerId || playerId,
      chosenType,
    );
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library: any[] = Array.isArray(player.library) ? player.library : [];
    return revealUntilMatchingCount(library, targetCount, (card) =>
      libraryCardMatchesChosenCreatureType(card, chosenType),
    );
  }

  // Generic: until you reveal X <type> cards, where X is the number of opponents you have
  {
    const untilXCards = raw.match(
      /^until you reveal x (.+?) cards,\s*where x is the number of opponents you have$/i,
    );
    if (untilXCards) {
      const typePhrase = String(untilXCards[1] || '').trim();
      const controllerId = String(ctx?.controllerId || playerId).trim() as PlayerID;
      const targetCount = countOpponents(state, controllerId);
      const player = state.players.find((p) => p.id === playerId) as any;
      if (!player) return null;
      const library: any[] = Array.isArray(player.library) ? player.library : [];
      return revealUntilMatchingCount(library, targetCount, (card) =>
        cardMatchesRevealUntilCriterion(card, `${typePhrase} card`),
      );
    }
  }

  const untilLegendaryCreatures = raw.match(
    /until you reveal x (.+?) cards,\s*where x is the number of legendary creatures you control/i,
  );
  if (untilLegendaryCreatures) {
    const typePhrase = String(untilLegendaryCreatures[1] || '').trim();
    const controllerId = String(ctx?.controllerId || playerId).trim();
    const targetCount = ((state.battlefield || []) as any[]).filter((perm) => {
      if (String(perm?.controller || '').trim() !== controllerId) return false;
      const typeLine = getCardTypeLineLower(perm?.card || perm);
      return typeLine.includes('legendary') && typeLine.includes('creature');
    }).length;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library: any[] = Array.isArray(player.library) ? player.library : [];
    return revealUntilMatchingCount(library, targetCount, (card) =>
      cardMatchesRevealUntilCriterion(card, `${typePhrase} card`),
    );
  }

  if (/^until a card with (?:that|the chosen) name is revealed$/i.test(raw)) {
    const chosenName = String(
      ctx?.selectorContext?.chosenCardName || ctx?.chosenCardName || '',
    ).trim().toLowerCase();
    if (!chosenName) return null;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    const revealedCards: any[] = [];
    for (let i = 0; i < library.length; i += 1) {
      const card = library[i];
      revealedCards.push(card);
      const name = String(card?.name || card?.card?.name || '').trim().toLowerCase();
      if (name === chosenName) return { count: i + 1, cards: revealedCards };
    }
    return { count: revealedCards.length, cards: revealedCards };
  }

  const untilXWhere = raw.match(/^until (?:you|they|that player|he or she) reveals? x (.+?) cards?,?\s*where x is (.+)$/i);
  if (untilXWhere) {
    const whereValue = evaluateModifyPtWhereX(
      state,
      (ctx?.controllerId || playerId) as PlayerID,
      `x is ${String(untilXWhere[2] || '').trim()}`,
      undefined,
      ctx,
    );
    if (whereValue === null) return null;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    const criterion = `${String(untilXWhere[1] || '').trim()} card`;
    return revealUntilMatchingCount(library, Math.max(0, Math.floor(whereValue)), (card) =>
      cardMatchesRevealUntilCriterion(card, criterion));
  }

  const untilXValue = raw.match(/^until (?:you|they|that player|he or she) reveals? x (.+)$/i);
  if (untilXValue) {
    const xValue = Number(ctx?.xValue);
    if (!Number.isFinite(xValue)) return null;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    const criterion = String(untilXValue[1] || '').trim().replace(/cards$/i, 'card');
    return revealUntilMatchingCount(library, Math.max(0, Math.floor(xValue)), (card) =>
      cardMatchesRevealUntilCriterion(card, criterion));
  }

  const untilThatMany = raw.match(/^until (?:you|they|that player|he or she) reveals? that many (.+)$/i);
  if (untilThatMany) {
    const antecedent = [
      ...(Array.isArray(ctx?.lastExiledCards) ? ctx.lastExiledCards : []),
      ...(Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : []),
    ];
    const seen = new Set<string>();
    const unique = antecedent.filter((card: any) => {
      const id = String(card?.id || card?.card?.id || '').trim();
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (unique.length === 0) return null;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    const criterion = String(untilThatMany[1] || '').trim().replace(/cards$/i, 'card');
    return revealUntilMatchingCount(library, unique.length, (card) =>
      cardMatchesRevealUntilCriterion(card, criterion));
  }

  const untilX = raw.match(/^until (?:you|they|that player|he or she) reveals? X (.+)$/i);
  if (untilX) {
    const xValue = Number(ctx?.xValue);
    const targetCount = Number.isFinite(xValue) ? Math.max(0, Math.floor(xValue)) : 0;
    const criterion = String(untilX[1] || '').trim().replace(/cards$/i, 'card');
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player || targetCount <= 0) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    return revealUntilMatchingCount(library, targetCount, (card) => cardMatchesRevealUntilCriterion(card, criterion));
  }

  const untilCount = raw.match(/^until (?:you|they|that player|he or she) reveals? (one|two|three|four|five|six|seven|eight|nine|ten|\d+) (.+)$/i);
  if (untilCount) {
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const word = String(untilCount[1] || '').toLowerCase();
    const targetCount = words[word] ?? Number.parseInt(word, 10);
    const criterion = String(untilCount[2] || '').trim().replace(/cards$/i, 'card');
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player || !Number.isFinite(targetCount) || targetCount <= 0) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    return revealUntilMatchingCount(library, targetCount, (card) => cardMatchesRevealUntilCriterion(card, criterion));
  }

  if (/until they reveal a card with mana value equal to 1 plus the exiled spell mana value$/i.test(raw)) {
    const exiled = [
      ...(Array.isArray(ctx?.lastExiledCards) ? ctx.lastExiledCards : []),
      ...(Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : []),
    ] as any[];
    const spellMv = Number(exiled[0]?.manaValue ?? exiled[0]?.cmc ?? exiled[0]?.card?.cmc ?? 0);
    const need = (Number.isFinite(spellMv) ? spellMv : 0) + 1;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    const revealedCards: any[] = [];
    for (let i = 0; i < library.length; i += 1) {
      const card = library[i];
      revealedCards.push(card);
      const mv = Number(card?.manaValue ?? card?.cmc ?? card?.card?.cmc ?? 0);
      if (mv === need) return { count: i + 1, cards: revealedCards };
    }
    return revealedCards.length > 0 ? { count: revealedCards.length, cards: revealedCards } : null;
  }

  if (/until they reveal an artifact card or x cards$/i.test(raw)) {
    const xValue = Number(ctx?.xValue);
    const cap = Number.isFinite(xValue) ? Math.max(0, Math.floor(xValue)) : 0;
    const player = state.players.find((p) => p.id === playerId) as any;
    if (!player) return null;
    const library = readPlayerZoneCards(state, playerId, player, 'library');
    const revealedCards: any[] = [];
    for (let i = 0; i < library.length; i += 1) {
      const card = library[i];
      revealedCards.push(card);
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      if (typeLine.includes('artifact') || (cap > 0 && revealedCards.length >= cap)) {
        return { count: i + 1, cards: revealedCards };
      }
    }
    return revealedCards.length > 0 ? { count: revealedCards.length, cards: revealedCards } : null;
  }

  const untilMatch = raw.match(/^until (?:you|they|that player|he or she) reveals? an? (.+)$/i);
  if (!untilMatch) return null;

  const player = state.players.find((p) => p.id === playerId) as any;
  if (!player) return null;
  const library = readPlayerZoneCards(state, playerId, player, 'library');
  const criterion = String(untilMatch[1] || '').trim();
  const revealedCards: any[] = [];

  for (let i = 0; i < library.length; i += 1) {
    const card = library[i];
    revealedCards.push(card);
    if (cardMatchesRevealUntilCriterion(card, criterion, ctx)) {
      return { count: i + 1, cards: revealedCards };
    }
  }

  return revealedCards.length > 0 ? { count: revealedCards.length, cards: revealedCards } : null;
}
