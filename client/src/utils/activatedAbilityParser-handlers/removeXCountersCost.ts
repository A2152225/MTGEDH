/**
 * Detect "Remove X <kind> counters" activation costs and cap the X picker
 * at the number of matching counters on the source permanent.
 *
 * Public entry symbols: parseRemoveXCountersCost, costHasRemoveXCounters,
 * countMatchingCountersOnPermanent, removeXCountersPickerProps.
 */

export const REMOVE_X_COUNTERS_COST_RE = /\bremove\s+x\s+([^,]+?)\s+counters?\b/i;

export type RemoveXCountersCostInfo = {
  kind: string;
  promptText: string;
};

export type RemoveXCountersPickerProps = {
  maxValue: number;
  titleText: string;
};

export function parseRemoveXCountersCost(cost: string): RemoveXCountersCostInfo | null {
  const match = String(cost || '').match(REMOVE_X_COUNTERS_COST_RE);
  if (!match) return null;
  const kind = String(match[1] || '').trim();
  if (!kind) return null;
  return { kind, promptText: `Remove X ${kind} counters` };
}

export function costHasRemoveXCounters(cost: string): boolean {
  return parseRemoveXCountersCost(cost) !== null;
}

/** Keys the server also accepts for +1/+1 and -1/-1 counters. */
export function counterKeyCandidates(kind: string): string[] {
  const ct = String(kind || '').trim();
  if (!ct) return [];
  if (/^\+?\s*1\s*\/\s*\+\s*1$/i.test(ct) || ct === '+1/+1') {
    return ['+1/+1', 'p1p1', 'plus_one', 'plusone', 'plus1plus1', '+1+1'];
  }
  if (/^-?\s*1\s*\/\s*-\s*1$/i.test(ct) || ct === '-1/-1') {
    return ['-1/-1', 'm1m1', 'minus_one', 'minusone', 'minus1minus1', '-1-1'];
  }
  const keys = [ct];
  if (ct.toLowerCase() !== ct) keys.push(ct.toLowerCase());
  return keys;
}

export function countMatchingCountersOnPermanent(
  counters: Record<string, number> | null | undefined,
  kind: string,
): number {
  if (!counters || !kind) return 0;
  let best = 0;
  const tried = new Set<string>();
  for (const key of counterKeyCandidates(kind)) {
    tried.add(key);
    const n = Number(counters[key]);
    if (Number.isFinite(n)) best = Math.max(best, Math.floor(n));
  }
  if (best === 0) {
    const wanted = kind.toLowerCase();
    for (const key of Object.keys(counters)) {
      if (tried.has(key)) continue;
      if (key.toLowerCase() !== wanted) continue;
      const n = Number(counters[key]);
      if (Number.isFinite(n)) best = Math.max(best, Math.floor(n));
    }
  }
  return Math.max(0, best);
}

export function removeXCountersPickerProps(
  cost: string,
  counters?: Record<string, number> | null,
): RemoveXCountersPickerProps | null {
  const info = parseRemoveXCountersCost(cost);
  if (!info) return null;
  return {
    maxValue: countMatchingCountersOnPermanent(counters, info.kind),
    titleText: info.promptText,
  };
}
