/** Capture both results from the original board, then merge the disjoint changes. */
export function applySimultaneousTapToggle(
  state: any,
  step: any,
  apply: (state: any, step: any) => any,
): any {
  const { simultaneousToggleSecond, ...first } = step;
  const untapped = apply(state, first);
  const tapped = apply(state, simultaneousToggleSecond);
  if (!untapped?.applied) return untapped;
  if (!tapped?.applied) return tapped;
  const before = new Map<string, any>(((state.battlefield || []) as any[]).map(p => [String(p.id), p]));
  const afterTap = new Map<string, any>(((tapped.state?.battlefield || []) as any[]).map(p => [String(p.id), p]));
  const battlefield = ((untapped.state?.battlefield || []) as any[]).map(p => {
    const id = String(p.id);
    const original = before.get(id);
    const changed = afterTap.get(id);
    if (original && original.tapped !== true && changed?.tapped === true) return changed;
    return p;
  });
  return {
    ...untapped,
    state: { ...untapped.state, battlefield },
    log: [...(untapped.log || []), ...(tapped.log || [])],
    lastTappedMatchingPermanentCount: tapped.lastTappedMatchingPermanentCount,
    lastTappedMatchingPermanentIds: tapped.lastTappedMatchingPermanentIds,
  };
}
