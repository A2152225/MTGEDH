/**
 * Origin parent: rules-engine/src/oracleIRExecutorConditionalStepSupport.ts
 * Cluster: "there are N or more <type> counters on this <permanent>" thresholds
 *   (Vengeance Mission quest counters).
 * Public: tryEvaluateSourceCounterThreshold
 */

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getSourceCounterCount } from './oracleIRExecutorConditionalStepSupportHelpers.js';

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

export function tryEvaluateSourceCounterThreshold(
  normalizedRaw: string,
  nextState: GameState,
  ctx: OracleIRExecutionContext,
): boolean | undefined {
  const match = String(normalizedRaw || '').match(
    /^there are (one|two|three|four|five|six|seven|eight|nine|ten|\d+) or more ([a-z0-9'+\/-]+) counters on this (?:enchantment|permanent|artifact|creature|land|vehicle)$/i,
  );
  if (!match) return undefined;
  const need = WORDS[String(match[1] || '').toLowerCase()] ?? Number(match[1]);
  if (!Number.isFinite(need) || need <= 0) return undefined;
  const count = getSourceCounterCount(nextState, ctx, String(match[2] || ''));
  return (count ?? 0) >= need;
}
