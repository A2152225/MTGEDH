// "You gain 2 life for each creature destroyed this way" / "draw a card for each ..." / "life equal to the number of creatures
// you controlled that were destroyed this way": count the permanents the earlier destroy step in
// this resolution actually destroyed (step ledger first, then moved snapshots).
//
// Public entry: resolveDestroyedThisWayAmount

import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { collectThisWayDestroyedObjects } from './oracleIRExecutorReferenceUtils';
import type { ReferencedObjectRuntime } from './oracleIRExecutorReferenceUtils';

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const PER_EACH_DESTROYED = /^(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:life|cards?)\s+)?for each (.+?) destroyed this way$/i;
const NUMBER_DESTROYED = /^the number of (.+?) (?:that (?:were|was) )?destroyed this way$/i;
const YOU_CONTROLLED = /\s+you controlled$/i;

function countDestroyed(
  ctx: OracleIRExecutionContext,
  expression: string,
  runtime: unknown,
  step: OracleEffectStep | undefined,
): number {
  const youControlled = YOU_CONTROLLED.test(expression);
  const counted = expression.replace(YOU_CONTROLLED, '').trim();
  const objects = collectThisWayDestroyedObjects(ctx, counted, runtime as ReferencedObjectRuntime | undefined, step);
  if (!youControlled) return objects.length;
  const controllerId = String(ctx.controllerId || '').trim();
  return objects.filter((obj: any) =>
    String(obj?.controllerId ?? obj?.controller ?? obj?.card?.controller ?? '').trim() === controllerId).length;
}

export function resolveDestroyedThisWayAmount(
  normalizedRaw: string,
  ctx: OracleIRExecutionContext,
  runtime?: unknown,
  step?: OracleEffectStep,
): number | null {
  const raw = String(normalizedRaw || '').trim();
  const perEach = raw.match(PER_EACH_DESTROYED);
  if (perEach) {
    const word = String(perEach[1] || '').toLowerCase();
    const per = /^\d+$/.test(word) ? Number.parseInt(word, 10) : COUNT_WORDS[word];
    if (!Number.isFinite(per)) return null;
    return Math.max(0, per * countDestroyed(ctx, String(perEach[2] || ''), runtime, step));
  }
  const numberOf = raw.match(NUMBER_DESTROYED);
  if (numberOf) return countDestroyed(ctx, String(numberOf[1] || ''), runtime, step);
  return null;
}
