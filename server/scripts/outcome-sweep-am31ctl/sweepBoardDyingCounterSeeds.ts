/**
 * Outcome sweep dying-object counter seeds.
 * Origin parent: server/scripts/outcome-sweep/sweepDriver.ts (deathPhase), counterKey in sweepBoardKeywordSeeds.ts.
 * Cluster: counters the swept permanent must carry when it dies so "if it had a revival counter" and
 *   "X is the number of +1/+1 counters on it" are exercised instead of reading as a false noop.
 * Public entry symbols: dyingCountersNeeded, applyDyingCounters.
 */
import { counterKey } from './sweepBoardKeywordSeeds.js';

const WORD_COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const REF = String.raw`(?:it|him|her|this [a-z]+|that [a-z]+)`;
// "had (no)? <n> [or more] <kind> counter(s) [on it]" -- the negative form is skipped on purpose.
const HAD_RE = new RegExp(String.raw`\bhad\s+(?!no\b)(?:(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:or more\s+)?)?([^,.]*?)\s*counters?\b`, 'g');
const NUMBER_ON_RE = new RegExp(String.raw`\bnumber of\s+([^,.]*?)\s*counters?\s+on\s+${REF}`, 'g');

function amountFor(raw: string | undefined): number {
  const word = String(raw || '').toLowerCase();
  const n = /^\d+$/.test(word) ? Number(word) : WORD_COUNT[word] ?? 1;
  // Never seed fewer than two: the effect should visibly scale with the count.
  return Math.max(2, n);
}

function kindFor(phrase: string): string {
  const key = counterKey(phrase.replace(/\b(?:a|an|the|one or more|any)\b/g, ''));
  // "counters on it" with no kind: +1/+1 is the common reading.
  return key && key !== 'counters' ? key : '+1/+1';
}

/** Counters a dying permanent needs for a dies-trigger line that reads its last-known counters. */
export function dyingCountersNeeded(line: string): Record<string, number> {
  const lower = String(line || '').toLowerCase();
  const counters: Record<string, number> = {};
  const add = (kind: string, amount: number) => { counters[kind] = Math.max(counters[kind] || 0, amount); };
  for (const match of lower.matchAll(HAD_RE)) add(kindFor(String(match[2] || '')), amountFor(match[1]));
  for (const match of lower.matchAll(NUMBER_ON_RE)) add(kindFor(String(match[1] || '')), 2);
  return counters;
}

/** Puts the needed counters on the permanent before it dies. Returns what was added. */
export function applyDyingCounters(perm: any, line: string): Record<string, number> {
  const needed = dyingCountersNeeded(line);
  if (!perm || Object.keys(needed).length === 0) return {};
  const counters = { ...(perm.counters || {}) };
  for (const [kind, amount] of Object.entries(needed)) if (!(Number(counters[kind]) >= amount)) counters[kind] = amount;
  perm.counters = counters;
  return needed;
}
