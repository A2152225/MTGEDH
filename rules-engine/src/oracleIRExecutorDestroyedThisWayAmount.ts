// "You gain 2 life for each creature destroyed this way" / "draw a card for each ..." / "life equal to the number of creatures
// you controlled that were destroyed this way": count the permanents the earlier destroy step in
// this resolution actually destroyed (step ledger first, then moved snapshots).
//
// Public entry: resolveDestroyedThisWayAmount

import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { collectThisWayDestroyedObjects } from './oracleIRExecutorReferenceUtils';
import type { ReferencedObjectRuntime } from './oracleIRExecutorReferenceUtils';
import { getCardManaValue } from './oracleIRExecutorPlayerExileUntilAmount';

const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const THIS_WAY_TAIL = '(?:that died|that (?:were|was) destroyed|destroyed|died) this way';
const PER_EACH_DESTROYED = new RegExp(
  `^(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:(?:life|cards?)\\s+)?for each (.+?) ${THIS_WAY_TAIL}$`,
  'i',
);
const NUMBER_DESTROYED = new RegExp(`^the number of (.+?) ${THIS_WAY_TAIL}$`, 'i');
const TOTAL_MANA_VALUE_DESTROYED = new RegExp(`^the total mana value of (.+?) ${THIS_WAY_TAIL}$`, 'i');
const YOU_CONTROLLED = /\s+you controlled$/i;
const THEY_CONTROLLED = /\s+(?:they|that player) controlled$/i;

function destroyedControllerId(obj: any): string {
  return String(obj?.controllerId ?? obj?.controller ?? obj?.card?.controller ?? '').trim();
}

function countDestroyed(
  ctx: OracleIRExecutionContext,
  expression: string,
  runtime: unknown,
  step: OracleEffectStep | undefined,
): number | null {
  const youControlled = YOU_CONTROLLED.test(expression);
  const theyControlled = THEY_CONTROLLED.test(expression);
  const counted = expression.replace(YOU_CONTROLLED, '').replace(THEY_CONTROLLED, '').trim();
  const objects = collectThisWayDestroyedObjects(ctx, counted, runtime as ReferencedObjectRuntime | undefined, step);
  if (theyControlled) {
    const playerId = String(ctx.selectorContext?.targetPlayerId || ctx.targetPlayerId || '').trim();
    if (!playerId) return null;
    return objects.filter((obj: any) => destroyedControllerId(obj) === playerId).length;
  }
  if (!youControlled) return objects.length;
  const controllerId = String(ctx.controllerId || '').trim();
  return objects.filter((obj: any) => destroyedControllerId(obj) === controllerId).length;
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
    const destroyed = countDestroyed(ctx, String(perEach[2] || ''), runtime, step);
    if (destroyed === null) return null;
    return Math.max(0, per * destroyed);
  }
  const numberOf = raw.match(NUMBER_DESTROYED);
  if (numberOf) return countDestroyed(ctx, String(numberOf[1] || ''), runtime, step);
  const totalManaValue = raw.match(TOTAL_MANA_VALUE_DESTROYED);
  if (totalManaValue) {
    const objects = collectThisWayDestroyedObjects(
      ctx,
      String(totalManaValue[1] || ''),
      runtime as ReferencedObjectRuntime | undefined,
      step,
    );
    return objects.reduce((sum: number, obj: any) => sum + Math.max(0, getCardManaValue(obj) ?? 0), 0);
  }
  return null;
}
