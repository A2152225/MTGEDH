/**
 * Intervening-if clauses that read the trigger source's last-known information (CR 608.2h) after it
 * left the battlefield:
 *   "if it had no counters on it", "if it had a revival counter on it", "if she was a nonland creature",
 *   "if he wasn't a Spirit".
 * Origin parent: oracleIRExecutorConditionalStepSupport.ts (evaluateConditionalWrapperCondition chain).
 * Public entry symbol: tryEvaluateConditionalSourceLastKnown.
 *
 * Returns undefined when the clause is not this shape, when the source is still on the battlefield, or
 * when no last-known snapshot was stamped (so a live-object evaluator or the gap record still answers).
 * Words this module can't check from the snapshot (attacking, equipped, tapped, token ...) also return
 * undefined instead of guessing.
 */
import type { EvaluateConditionalWrapperConditionParams } from './oracleIRExecutorConditionalStepSupportHelpers.js';
import { getSourceLastKnownPermanent, readSourceLastKnownStat, sourceIdsReferToSamePermanent } from './oracleIRExecutorSourceLastKnown';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

const SUBJECT = String.raw`(?:it|he|she|this [a-z]+)`;
const QUANTITY_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const HAD_COUNTERS = new RegExp(
  String.raw`^${SUBJECT} (had|didn't have|did not have) (?:(no|an?|one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?: or more)? )?(?:([^ ,]+) )?counters?(?: on (?:it|him|her|this [a-z]+))?$`,
);
const STAT_WAS = new RegExp(
  String.raw`^(?:its|his|her|this [a-z]+'s) (power|toughness|mana value) was (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) or (greater|more|less|fewer)$`,
);
const WAS_TYPE = new RegExp(String.raw`^${SUBJECT} (was|wasn't|was not) (?:a|an) ([a-z-]+(?: [a-z-]+)*)$`);
/** State a last-known permanent snapshot does not carry; never answered from here. */
const UNCHECKABLE_WORDS = new Set([
  'attacking', 'blocking', 'blocked', 'tapped', 'untapped', 'equipped', 'enchanted', 'enchanting', 'attached', 'kicked',
  'cast', 'monstrous', 'renowned', 'suspected', 'saddled', 'exerted', 'token', 'nontoken', 'card', 'spell', 'face-down',
  'white', 'blue', 'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored', 'another', 'other',
]);

function totalCounters(counters: Record<string, unknown>): number {
  return Object.values(counters).reduce<number>((sum, value) => sum + Math.max(0, Number(value) || 0), 0);
}

function evaluateHadCounters(match: RegExpMatchArray, lastKnown: any): boolean {
  const negated = match[1] !== 'had';
  const quantityWord = match[2];
  const kind = (match[3] || '').toLowerCase();
  const counters = (lastKnown?.counters && typeof lastKnown.counters === 'object' ? lastKnown.counters : {}) as Record<string, unknown>;
  const have = kind
    ? Object.entries(counters).reduce((sum, [key, value]) => (key.toLowerCase() === kind ? sum + (Number(value) || 0) : sum), 0)
    : totalCounters(counters);
  if (quantityWord === 'no') return negated ? have > 0 : have === 0;
  const need = quantityWord === undefined ? 1 : /^\d+$/.test(quantityWord) ? Number(quantityWord) : QUANTITY_WORDS[quantityWord] ?? 1;
  const hasEnough = have >= need;
  return negated ? !hasEnough : hasEnough;
}

function evaluateWasType(match: RegExpMatchArray, lastKnown: any): boolean | undefined {
  const words = String(match[2] || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.some((word) => UNCHECKABLE_WORDS.has(word))) return undefined;
  const typeLine = getExecutorTypeLineLower(lastKnown);
  if (!typeLine) return undefined;
  const typeWords = new Set(typeLine.split(/[\s—-]+/).filter(Boolean));
  const matches = words.every((word) => (word.startsWith('non') && word.length > 3 ? !typeWords.has(word.slice(3)) : typeWords.has(word)));
  return match[1] === 'was' ? matches : !matches;
}

export function tryEvaluateConditionalSourceLastKnown(
  params: EvaluateConditionalWrapperConditionParams & { readonly normalizedRaw: string },
): boolean | undefined {
  const text = String(params.normalizedRaw || '').trim().replace(/\.$/, '');
  const hadCounters = text.match(HAD_COUNTERS);
  const wasType = hadCounters ? null : text.match(WAS_TYPE);
  const statWas = hadCounters || wasType ? null : text.match(STAT_WAS);
  if (!hadCounters && !wasType && !statWas) return undefined;
  if (statWas) {
    const value = readSourceLastKnownStat(params.nextState, params.ctx, statWas[1] === 'mana value' ? 'mana_value' : statWas[1]);
    if (value === null) return undefined;
    const need = /^\d+$/.test(statWas[2]) ? Number(statWas[2]) : QUANTITY_WORDS[statWas[2]] ?? 1;
    return statWas[3] === 'greater' || statWas[3] === 'more' ? value >= need : value <= need;
  }
  // While the source is still on the battlefield its current state answers, not a stale snapshot.
  if (findLiveSourcePermanent(params.nextState, params.ctx)) return undefined;
  const lastKnown = getSourceLastKnownPermanent(params.nextState, params.ctx);
  if (!lastKnown) {
    if (!hadCounters) return undefined;
    const live = findLiveSourcePermanent(params.nextState, params.ctx);
    return live ? evaluateHadCounters(hadCounters, live) : undefined;
  }
  return hadCounters ? evaluateHadCounters(hadCounters, lastKnown) : evaluateWasType(wasType!, lastKnown);
}

/** The source permanent while it is still on the battlefield (its current counters are what it "has"). */
function findLiveSourcePermanent(state: any, ctx: any): any | null {
  const sourceId = String(ctx?.sourceId || '').trim();
  if (!sourceId) return null;
  const battlefield = Array.isArray(state?.battlefield) ? (state.battlefield as any[]) : [];
  return battlefield.find((perm) => sourceIdsReferToSamePermanent(String(perm?.id || '').trim(), sourceId)) || null;
}
