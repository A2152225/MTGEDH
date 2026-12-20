/**
 * Conditional clauses that test a referenced object or the cards an earlier step handled:
 *   - "that creature is white", "that creature is another Hero", "that land was a snow land",
 *     "the sacrificed creature was a Hamster", "the exiled card is a snow land", "it isn't a token",
 *     "it's not a Spirit", "this Equipment isn't a creature", "it wasn't attacking", "it's blocking"
 *   - "that permanent's mana value was 3 or less", "that card has mana value 2 or less",
 *     "the discovered card's mana value is less than 10"
 *   - "you discard a creature card this way", "that player discards an artifact card this way",
 *     "you put a noncreature, nonland card into your graveyard this way",
 *     "one or more creature cards were put into that graveyard this way"
 *   - "you control a Wolf or Werewolf", "you controlled that creature",
 *     "target opponent controls more lands than you", "that card has the chosen name"
 * Origin parent: oracleIRExecutorConditionalStepSupport.ts (evaluateConditionalWrapperCondition chain); it runs
 * only after the older evaluators returned null.
 * Public entry symbol: tryEvaluateConditionalReferentPredicateClause.
 * Returns undefined when the subject can't be located or a word is outside the descriptor grammar.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolveReferencedObject } from './oracleIRExecutorReferenceUtils';
import { getSourceLastKnownPermanent, sourceIdsReferToSamePermanent } from './oracleIRExecutorSourceLastKnown';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import { getColorsFromObject } from './oracleIRExecutorManaUtils';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';
import { parseConditionCountWord } from './oracleIRExecutorConditionalStepCastHistoryClauses';

type ClauseParams = {
  readonly normalizedRaw: string;
  readonly nextState: GameState;
  readonly controllerId: PlayerID;
  readonly ctx: OracleIRExecutionContext;
  readonly lastMovedCards?: readonly any[];
  readonly lastDiscardedCards?: readonly any[];
};

const SUBJECT = String.raw`(that creature|that permanent|that land|that card|that artifact|that enchantment|that planeswalker|it|the exiled card|the discarded card|the sacrificed creature|the sacrificed permanent|the sacrificed artifact|the revealed card|the milled card|the discovered card|this equipment|this creature|this permanent|this artifact|this land|this vehicle)`;
const COPULA = new RegExp('^' + SUBJECT + "(?:'s| is| was)( not|n't)? (.+)$");
const MANA_VALUE = new RegExp(
  '^' + SUBJECT + "(?:'s mana value (?:is|was)| has mana value| had mana value) (?:(\\w+) or (less|fewer|more|greater)|(less|greater) than (\\w+)|(\\w+))$",
);
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const STOP_WORDS = new Set([
  'this', 'that', 'turn', 'game', 'damage', 'dealt', 'by', 'with', 'to', 'from', 'the', 'of', 'on', 'under', 'named', 'chosen',
  'same', 'name', 'as', 'your', 'you', 'its', 'their', 'counter', 'counters', 'cast', 'way', 'put', 'and', 'or', 'blocked',
  'equipped', 'enchanted', 'attached', 'face-down', 'face-up', 'kicked', 'monstrous', 'renowned', 'suspected', 'saddled',
]);
const ADJECTIVE_WORDS = new Set([
  'another', 'token', 'nontoken', 'white', 'blue', 'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored',
  'attacking', 'blocking', 'tapped', 'untapped', 'legendary', 'snow', 'basic', 'nonbasic',
]);

function idOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

function lastOf(list: unknown): any | null {
  return Array.isArray(list) && list.length > 0 ? list[list.length - 1] : null;
}

/**
 * The departed source's last-known copy. A trigger's sourceId is often its stack item id, which the shared helper
 * can't match against the stamped copy, so a stamped copy whose permanent is gone from the battlefield also counts.
 */
function departedSourceLastKnown(state: GameState, ctx: OracleIRExecutionContext): any | null {
  const viaHelper = getSourceLastKnownPermanent(state, ctx);
  if (viaHelper) return viaHelper;
  const lastKnown = (ctx as any).sourceLastKnownPermanent;
  const lastKnownId = idOf(lastKnown?.id);
  if (!lastKnown || typeof lastKnown !== 'object' || !lastKnownId) return null;
  const live = ((state?.battlefield || []) as any[]).some((perm) => sourceIdsReferToSamePermanent(idOf(perm?.id), lastKnownId));
  return live ? null : lastKnown;
}

function findSourcePermanent(state: GameState, ctx: OracleIRExecutionContext): any | null {
  const sourceId = idOf(ctx.sourceId);
  if (!sourceId) return null;
  const live = ((state?.battlefield || []) as any[]).find((perm) => sourceIdsReferToSamePermanent(idOf(perm?.id), sourceId));
  return live ?? departedSourceLastKnown(state, ctx);
}

function hasBoundTarget(ctx: OracleIRExecutionContext): boolean {
  const selector = (ctx.selectorContext || {}) as any;
  const sourceId = idOf(ctx.sourceId);
  // A trigger bound to its own stack item id has no real target.
  return [ctx.targetPermanentId, ctx.targetCreatureId, selector.targetPermanentId, selector.targetCreatureId, (ctx as any).lastReferencedPermanentId]
    .some((id) => Boolean(idOf(id)) && idOf(id) !== sourceId);
}

function resolveSubject(subject: string, params: ClauseParams): any | null {
  const { nextState, ctx } = params;
  const runtime = {
    lastMovedCards: params.lastMovedCards,
    lastDiscardedCards: params.lastDiscardedCards,
    lastSacrificedPermanents: (ctx as any).lastSacrificedPermanents,
  };
  if (subject.startsWith('this ')) return findSourcePermanent(nextState, ctx);
  if (subject === 'the exiled card') {
    return lastOf(params.lastMovedCards) ?? lastOf((ctx as any).lastMovedCards) ?? lastOf((ctx as any).lastExiledCards);
  }
  if (subject === 'the discarded card') {
    // A discard step records the card on lastDiscardedCards; a discard cost may only show up as the last moved card.
    return lastOf(params.lastDiscardedCards) ?? lastOf((ctx as any).lastDiscardedCards) ?? lastOf(params.lastMovedCards);
  }
  if (subject.startsWith('the sacrificed ')) return lastOf((ctx as any).lastSacrificedPermanents);
  if (subject === 'the revealed card') return lastOf((ctx as any).lastRevealedCards);
  if (subject === 'the milled card') return lastOf((ctx as any).lastMilledCards) ?? lastOf(params.lastMovedCards);
  if (subject === 'the discovered card') return (ctx as any).lastDiscoveredCard ?? null;
  if (subject === 'it' && !hasBoundTarget(ctx)) {
    // A leaves-the-battlefield trigger's "it" is its source; read the last-known copy (CR 608.2h).
    const lastKnown = departedSourceLastKnown(nextState, ctx);
    if (lastKnown) return lastKnown;
  }
  const referenced = resolveReferencedObject(nextState, ctx, runtime);
  // resolveReferencedObject falls back to the source itself; "it" / "that card" never means the source here
  // (a source subject is written "this ..."), so an unbound pronoun stays undecided instead of testing the source.
  if (referenced && sourceIdsReferToSamePermanent(idOf(referenced?.id), idOf(ctx.sourceId))) return null;
  return referenced;
}

const COMBAT_OR_STATUS_WORDS = new Set(['attacking', 'blocking', 'tapped', 'untapped']);

/**
 * "When this creature dies, if it isn't a token / if it's not a Spirit": with no last-known copy stamped, the
 * source card in its new zone still answers printed characteristics (type, color, token-ness), never combat or
 * tapped status, which only the battlefield object had.
 */
function resolveDepartedSourceCard(subject: string, words: readonly string[], params: ClauseParams): any | null {
  const { nextState, ctx } = params;
  if (subject !== 'it' || hasBoundTarget(ctx) || words.some((word) => COMBAT_OR_STATUS_WORDS.has(word))) return null;
  const sourceId = idOf(ctx.sourceId);
  if (!sourceId) return null;
  if (((nextState?.battlefield || []) as any[]).some((perm) => sourceIdsReferToSamePermanent(idOf(perm?.id), sourceId))) return null;
  const found = resolveReferencedObject(nextState, ctx, {});
  return found && sourceIdsReferToSamePermanent(idOf(found?.id), sourceId) ? found : null;
}

function isTokenObject(object: any): boolean {
  return object?.isToken === true || object?.token === true || object?.card?.isToken === true || object?.card?.token === true;
}

function isAttacking(object: any): boolean {
  return Boolean(object?.attacking) || object?.isAttacking === true;
}

function isBlocking(object: any): boolean {
  const blocking = object?.blocking ?? object?.blockingIds;
  if (Array.isArray(blocking)) return blocking.length > 0;
  return Boolean(blocking) || object?.isBlocking === true;
}

/** True when a status word can't be read from an object that has left the battlefield (its snapshot may predate combat). */
function departedStatusUnknown(object: any, words: readonly string[], state: GameState): boolean {
  if (!words.some((word) => COMBAT_OR_STATUS_WORDS.has(word))) return false;
  const objectId = idOf(object?.id);
  if (objectId && ((state?.battlefield || []) as any[]).some((perm) => sourceIdsReferToSamePermanent(idOf(perm?.id), objectId))) return false;
  const has = (key: string) => object?.[key] !== undefined;
  const attackingKnown = has('attacking') || has('isAttacking');
  const blockingKnown = has('blocking') || has('blockingIds') || has('isBlocking');
  const phase = String((state as any)?.phase || '').toLowerCase();
  const step = String((state as any)?.step || '').toLowerCase();
  // "precombatMain" / "postcombatMain" name main phases; only the combat phase or a combat step means combat.
  const inCombat = step ? /combat|attack|block|damage/.test(step) : /^combat/.test(phase);
  const outsideCombat = Boolean(phase || step) && !inCombat;
  for (const word of words) {
    if (word === 'attacking' && !(attackingKnown || (blockingKnown && isBlocking(object)) || outsideCombat)) return true;
    if (word === 'blocking' && !(blockingKnown || (attackingKnown && isAttacking(object)) || outsideCombat)) return true;
    if ((word === 'tapped' || word === 'untapped') && !has('tapped')) return true;
  }
  return false;
}

/** Splits "a legendary enchantment" / "an artifact card" / "noncreature, nonland card" into descriptor words. */
export function parseConditionDescriptor(raw: string): { words: string[]; article: boolean } | null {
  let text = String(raw || '').trim().replace(/\.$/, '');
  let article = false;
  const articleMatch = text.match(/^(?:a|an)\s+(.+)$/);
  if (articleMatch) {
    article = true;
    text = articleMatch[1]!;
  }
  const words = text.split(/[\s,]+/).filter(Boolean).filter((word) => word !== 'card' && word !== 'cards' && word !== 'permanent');
  if (words.length === 0 || words.length > 4) return null;
  if (words.some((word) => STOP_WORDS.has(word) || !/^[a-z][a-z-]*$/.test(word))) return null;
  const unknownAllowed = article || words.includes('another');
  if (!unknownAllowed && words.some((word) => !ADJECTIVE_WORDS.has(word))) return null;
  return { words, article };
}

/** True when the object matches every descriptor word; null when a word can't be judged from the object. */
export function objectMatchesConditionDescriptor(object: any, words: readonly string[], sourceId: string): boolean | null {
  const typeLine = getExecutorTypeLineLower(object);
  const typeWords = new Set(typeLine.split(/[\s\u2014-]+/).filter(Boolean));
  const colors = getColorsFromObject(object);
  for (const word of words) {
    let ok: boolean;
    if (word === 'another') ok = !sourceId || !sourceIdsReferToSamePermanent(idOf(object?.id), sourceId);
    else if (word === 'token') ok = isTokenObject(object);
    else if (word === 'nontoken') ok = !isTokenObject(object);
    else if (word in COLORS) ok = colors.includes(COLORS[word]!);
    else if (word === 'colorless') ok = colors.length === 0;
    else if (word === 'multicolored') ok = colors.length >= 2;
    else if (word === 'monocolored') ok = colors.length === 1;
    else if (word === 'attacking') ok = isAttacking(object);
    else if (word === 'blocking') ok = isBlocking(object);
    else if (word === 'tapped') ok = object?.tapped === true;
    else if (word === 'untapped') ok = object?.tapped !== true;
    else {
      if (!typeLine) return null;
      const negated = word.startsWith('non') && word.length > 3;
      const base = negated ? word.slice(3).replace(/^-/, '') : word;
      const singular = base.endsWith('s') && !typeWords.has(base) ? base.slice(0, -1) : base;
      const has = typeWords.has(base) || typeWords.has(singular);
      ok = negated ? !has : has;
    }
    if (!ok) return false;
  }
  return true;
}

function compareManaValue(value: number, match: RegExpMatchArray): boolean | undefined {
  if (match[2] !== undefined) {
    const bound = parseConditionCountWord(match[2]);
    if (bound === null) return undefined;
    return match[3] === 'less' || match[3] === 'fewer' ? value <= bound : value >= bound;
  }
  if (match[4] !== undefined) {
    const bound = parseConditionCountWord(match[5]);
    if (bound === null) return undefined;
    return match[4] === 'less' ? value < bound : value > bound;
  }
  const exact = parseConditionCountWord(match[6]);
  return exact === null ? undefined : value === exact;
}

function handSize(state: GameState, playerId: string): number | null {
  const player = ((state?.players || []) as any[]).find((entry) => idOf(entry?.id) === playerId);
  const hand = player?.hand ?? (state as any)?.zones?.[playerId]?.hand;
  if (Array.isArray(hand)) return hand.length;
  const count = Number((state as any)?.zones?.[playerId]?.handCount);
  return Number.isFinite(count) ? count : null;
}

function anyCardMatches(cards: readonly any[], descriptorRaw: string, sourceId: string): boolean | undefined {
  const descriptor = parseConditionDescriptor('a ' + descriptorRaw);
  if (!descriptor) return undefined;
  let undecided = false;
  for (const card of cards) {
    const verdict = objectMatchesConditionDescriptor(card, descriptor.words, sourceId);
    if (verdict === true) return true;
    if (verdict === null) undecided = true;
  }
  return undecided ? undefined : false;
}

function countControlled(state: GameState, playerId: string, typeWord: string): number {
  const singular = typeWord.replace(/s$/, '');
  return ((state?.battlefield || []) as any[]).filter((perm) => {
    if (idOf(perm?.controller) !== playerId) return false;
    return singular === 'permanent' || getExecutorTypeLineLower(perm).split(/[\s\u2014-]+/).includes(singular);
  }).length;
}

export function tryEvaluateConditionalReferentPredicateClause(params: ClauseParams): boolean | undefined {
  const { nextState, ctx } = params;
  const controllerId = idOf(params.controllerId);
  const sourceId = idOf(ctx.sourceId);
  const text = String(params.normalizedRaw || '').trim().replace(/\.$/, '');
  if (!text) return undefined;

  const discarded = text.match(/^(you|that player|target player|they|that opponent) discards? (?:a|an|one or more) (.+?) cards? this way$/);
  if (discarded) {
    const cards = [...(params.lastDiscardedCards || []), ...(((ctx as any).lastDiscardedCards as any[]) || [])];
    if (cards.length > 0) return anyCardMatches(cards, discarded[2]!, sourceId);
    const playerId = discarded[1] === 'you'
      ? controllerId
      : idOf(ctx.targetPlayerId ?? (ctx.selectorContext as any)?.targetPlayerId ?? (ctx as any).thatPlayerId);
    // Nothing was discarded only when that player's hand is empty; otherwise the discard has not happened yet.
    return playerId && handSize(nextState, playerId) === 0 ? false : undefined;
  }

  const putIntoGraveyard = text.match(/^(?:you put (?:a|an) (.+?) cards? into your graveyard this way|one or more (.+?) cards (?:were|was) put into (?:that|your|a|their) graveyard this way)$/);
  if (putIntoGraveyard) {
    const cards = [...(params.lastMovedCards || []), ...(params.lastDiscardedCards || []), ...(((ctx as any).lastMilledCards as any[]) || [])];
    if (cards.length === 0) return undefined;
    return anyCardMatches(cards, (putIntoGraveyard[1] ?? putIntoGraveyard[2])!, sourceId);
  }

  const controlEither = text.match(/^you control (?:a|an) ([a-z-]+(?:(?:, | or |, or )(?:a |an )?[a-z-]+)+)$/);
  if (controlEither) {
    const options = controlEither[1]!.split(/,\s*(?:or\s+)?|\s+or\s+/).map((word) => word.replace(/^(?:a|an)\s+/, '').trim()).filter(Boolean);
    if (options.some((word) => STOP_WORDS.has(word))) return undefined;
    return ((nextState?.battlefield || []) as any[]).some((perm) => {
      if (idOf(perm?.controller) !== controllerId) return false;
      return options.some((word) => objectMatchesConditionDescriptor(perm, [word], sourceId) === true);
    });
  }

  if (/^you controlled (?:that creature|that permanent|it)$/.test(text)) {
    const referenced = resolveSubject('that creature', params);
    const controller = idOf(referenced?.controller ?? referenced?.controllerId);
    return controller ? controller === controllerId : undefined;
  }

  const controlsMore = text.match(/^(target opponent|target player|that player|that opponent) controls more (lands|creatures|artifacts|enchantments|permanents) than you$/);
  if (controlsMore) {
    const selector = (ctx.selectorContext || {}) as any;
    const playerId = idOf(ctx.targetOpponentId ?? selector.targetOpponentId ?? ctx.targetPlayerId ?? selector.targetPlayerId);
    if (!playerId) return undefined;
    return countControlled(nextState, playerId, controlsMore[2]!) > countControlled(nextState, controllerId, controlsMore[2]!);
  }

  if (/^that card has the chosen name$/.test(text)) {
    const chosen = String((ctx as any).chosenCardName ?? (ctx as any).chosenName ?? (ctx.selectorContext as any)?.chosenCardName ?? '').trim().toLowerCase();
    const card = resolveSubject('that card', params);
    if (!chosen || !card) return undefined;
    return String(card?.name ?? card?.card?.name ?? '').trim().toLowerCase() === chosen;
  }

  const manaValue = text.match(MANA_VALUE);
  if (manaValue) {
    const subject = resolveSubject(manaValue[1]!, params);
    const value = subject ? getCardManaValue(subject) : null;
    if (value === null || value === undefined) {
      if (manaValue[1] === 'the discovered card' && Number.isFinite(Number((ctx as any).lastDiscoveredCardManaValue))) {
        return compareManaValue(Number((ctx as any).lastDiscoveredCardManaValue), manaValue);
      }
      return undefined;
    }
    return compareManaValue(value, manaValue);
  }

  const copula = text.match(COPULA);
  if (copula) {
    const descriptor = parseConditionDescriptor(copula[3]!);
    if (!descriptor) return undefined;
    // "if it's a land card" refers to the last revealed, exiled, or moved card.
    if (copula[1] === 'it' && /\bcards?\b/.test(copula[3]!)) {
      const revealedOrMoved = lastOf((ctx as any).lastRevealedCards)
        ?? lastOf((ctx as any).lastExiledCards)
        ?? lastOf(params.lastMovedCards)
        ?? lastOf((ctx as any).lastMovedCards);
      if (!revealedOrMoved) return undefined;
      const verdict = objectMatchesConditionDescriptor(revealedOrMoved, descriptor.words, sourceId);
      if (verdict === null) return undefined;
      return copula[2] ? !verdict : verdict;
    }
    const subject = resolveSubject(copula[1]!, params) ?? resolveDepartedSourceCard(copula[1]!, descriptor.words, params);
    if (!subject || departedStatusUnknown(subject, descriptor.words, nextState)) return undefined;
    const verdict = objectMatchesConditionDescriptor(subject, descriptor.words, sourceId);
    if (verdict === null) return undefined;
    return copula[2] ? !verdict : verdict;
  }

  return undefined;
}
