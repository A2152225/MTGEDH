/** Separate instances of "another target" in a spell cannot choose an earlier target again (CR 115.3). */
export function isDistinctSpellTargetStep(step: any): boolean {
  return /^another target(?: (?:creature or planeswalker|creature|planeswalker|player|permanent|artifact|enchantment|land))?$/i
    .test(String(step?.targetDescription || '').trim());
}

export function repeatsEarlierDistinctSpellTarget(pendingCast: any, step: any, selections: readonly string[]): boolean {
  if (!isDistinctSpellTargetStep(step)) return false;
  const prior: string[] = Array.isArray(pendingCast?.targets) ? pendingCast.targets.map(String) : [];
  return (selections || []).some((id) => prior.includes(String(id)));
}

export function excludeEarlierTargetsFromDistinctSpellSteps(pendingCast: any, current: any, remaining: readonly any[]): void {
  const prior = new Set<string>((Array.isArray(pendingCast?.targets) ? pendingCast.targets : []).map(String));
  for (const next of remaining) {
    if (!next || String(next.id) === String(current?.id) || !isDistinctSpellTargetStep(next)) continue;
    next.validTargets = (Array.isArray(next.validTargets) ? next.validTargets : [])
      .filter((target: any) => !prior.has(String(target?.id)));
    next.disallowPreviouslyChosenTargets = true;
  }
}
