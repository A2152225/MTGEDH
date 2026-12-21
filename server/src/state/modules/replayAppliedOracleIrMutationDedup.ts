// server/src/state/modules/replayAppliedOracleIrMutationDedup.ts
//
// Oracle IR (IR primary) persists a resolving spell's outcome as oracleIrReplayMutation
// events (createToken, mill, updateCounters, ...). Some replay drivers re-apply those
// recorded outcomes with applyEvent and then apply a plain resolveTopOfStack event
// outside game.replay (isReplaying is false there, so resolveTopOfStack live-resolves
// the spell). The IR spell then ran a second time on top of its recorded outcome, e.g.
// Summons of Saruman flashback amassed twice: the Army ended with four +1/+1 counters
// instead of two.
//
// Track which stack items already had recorded IR outcome mutations applied to this
// game, and let the IR spell path treat such a spell as already resolved.

const APPLIED_KEY = '_replayAppliedOracleIrMutationSources';

function appliedSet(ctx: unknown, create: boolean): Set<string> | undefined {
  const c = ctx as Record<string, unknown> | null;
  if (!c || typeof c !== 'object') return undefined;
  let set = c[APPLIED_KEY] as Set<string> | undefined;
  if (!(set instanceof Set) && create) {
    set = new Set<string>();
    Object.defineProperty(c, APPLIED_KEY, { value: set, enumerable: false, configurable: true, writable: true });
  }
  return set instanceof Set ? set : undefined;
}

/** Record an applied oracleIrReplayMutation event (called for every applied event). */
export function noteAppliedOracleIrReplayMutation(ctx: unknown, event: unknown): void {
  const e = event as Record<string, unknown> | null;
  if (!e || typeof e !== 'object' || e.oracleIrReplayMutation !== true) return;
  const sourceId = String(e.oracleIrSourceId || '').trim();
  if (!sourceId) return;
  appliedSet(ctx, true)?.add(sourceId);
}

/** True when recorded IR outcome mutations of this stack item were already applied. */
export function oracleIrOutcomeAlreadyAppliedByReplayMutations(ctx: unknown, sourceId: unknown): boolean {
  const id = String(sourceId || '').trim();
  if (!id) return false;
  return appliedSet(ctx, false)?.has(id) === true;
}
