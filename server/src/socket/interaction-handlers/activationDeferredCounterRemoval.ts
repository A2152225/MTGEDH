/**
 * socket/interaction-handlers/activationDeferredCounterRemoval.ts
 *
 * "Remove N <counter> counters from this permanent" activation costs are validated up front but paid once the
 * activation is committed (CR 602.2b/602.2h). This applies them to the source permanent and returns the evidence
 * recorded on the activation event. Shared by the generic stack path and the library-search (tutor) path, which used to
 * return before any counter was removed (Night Dealings kept all its theft counters).
 *
 * Public entry symbols: applyDeferredCounterRemovals.
 */

export type CounterRemovalEntry = { counterType: string; count: number };
export type RemovedCounterEvidence = { permanentId: string; counterType: string; count: number };

export async function applyDeferredCounterRemovals(
  game: any,
  gameId: string,
  permanentId: string,
  permanent: any,
  entries: ReadonlyArray<CounterRemovalEntry>,
  saver: 'updateCounters' | 'activateBattlefieldAbility' = 'updateCounters',
): Promise<RemovedCounterEvidence[]> {
  const removed: RemovedCounterEvidence[] = [];
  for (const entry of entries) {
    const counterType = String(entry?.counterType || '').trim();
    const count = Number(entry?.count || 0);
    if (!counterType || !Number.isFinite(count) || count < 0) continue;
    if (count === 0) {
      removed.push({ permanentId: String(permanentId), counterType, count: 0 });
      continue;
    }

    try {
      const ctx = {
        state: game.state,
        libraries: (game as any).libraries,
        bumpSeq: typeof (game as any).bumpSeq === 'function' ? (game as any).bumpSeq.bind(game) : (() => {}),
        rng: (game as any).rng,
        gameId,
      } as any;
      const { updateCounters } = await import('../../state/modules/counters_tokens.js');
      updateCounters(ctx, String(permanentId), { [counterType]: -count }, {
        skipEventPersistence: saver === 'activateBattlefieldAbility',
      });
    } catch {
      // best-effort direct mutation fallback
      permanent.counters = permanent.counters || {};
      const next = Math.max(0, Number(permanent.counters[counterType] || 0) - count);
      if (next > 0) permanent.counters[counterType] = next;
      else delete permanent.counters[counterType];
    }

    removed.push({ permanentId: String(permanentId), counterType, count });
  }
  return removed;
}
