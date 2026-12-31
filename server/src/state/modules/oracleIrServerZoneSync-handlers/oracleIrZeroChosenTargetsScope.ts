// While a triggered ability resolves after its controller chose zero targets for an "up to N target"
// clause (CR 115.6), that clause has nothing to do and must not ask for targets a second time.
// Public: withZeroChosenTargets, isDeclinedZeroTargetClause.

let active: { controller: string; sourceName: string } | null = null;

export function withZeroChosenTargets<T>(triggerItem: any, controller: string, sourceName: string, run: () => T): T {
  const previous = active;
  const none = Array.isArray(triggerItem?.targets) && triggerItem.targets.length === 0;
  active = none ? { controller: String(controller), sourceName: String(sourceName) } : null;
  try {
    return run();
  } finally {
    active = previous;
  }
}

export function isDeclinedZeroTargetClause(controller: string, sourceName: string, raw: string): boolean {
  return active !== null && active.controller === String(controller) && active.sourceName === sourceName
    && /\b(?:up to (?:one|two|three|four|five|six|x|that many|\d+)|any number of) (?:other |another )?target/i.test(raw);
}
