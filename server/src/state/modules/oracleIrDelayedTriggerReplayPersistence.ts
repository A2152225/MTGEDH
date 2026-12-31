/**
 * Origin parent: oracleIrServerApplyReplayDiffPersist.ts
 * Cluster: persist newly scheduled delayedTriggerRegistry entries so reload
 *   restores Glass Asp / Nafs Asp draw-step unless-pay triggers.
 * Public: snapshotDelayedTriggerIds, persistDelayedTriggerDiffsFromOracleIR
 */

import type { GameContext } from '../context.js';
import { appendEvent } from '../../db/index.js';
import { debugWarn } from '../../utils/debug.js';

function appendDelayedTriggerEvent(ctx: GameContext, payload: Record<string, unknown>): void {
  if ((ctx as any).isReplaying) return;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;
  // Same contract as the other replay-diff writers: the effect is already applied, so a failed
  // append must not report the whole resolution as unhandled.
  try {
    appendEvent(
      gameId,
      Number((ctx as any).seq?.value ?? (ctx as any).seq ?? (ctx.state as any)?.seq ?? 0),
      'executeEffect',
      payload,
    );
    if (typeof (ctx as any).bumpSeq === 'function') (ctx as any).bumpSeq();
  } catch (err) {
    debugWarn(1, '[OracleIR] appendEvent(delayed trigger) failed:', err);
  }
}

export function snapshotDelayedTriggerIds(state: any): Set<string> {
  const triggers = Array.isArray(state?.delayedTriggerRegistry?.triggers)
    ? state.delayedTriggerRegistry.triggers
    : [];
  return new Set(triggers.map((entry: any) => String(entry?.id || '').trim()).filter(Boolean));
}

export function persistDelayedTriggerDiffsFromOracleIR(
  ctx: GameContext,
  beforeIds: Set<string>,
  state: any,
  bridge?: { sourceId?: string; sourceName?: string; effectProgramMutation?: boolean },
): void {
  const triggers = Array.isArray(state?.delayedTriggerRegistry?.triggers)
    ? state.delayedTriggerRegistry.triggers
    : [];
  for (const entry of triggers) {
    const id = String(entry?.id || '').trim();
    if (!id || beforeIds.has(id)) continue;
    appendDelayedTriggerEvent(ctx, {
      effectType: 'registerDelayedTrigger',
      entry,
      ...(bridge?.sourceId ? { oracleIrSourceId: bridge.sourceId } : {}),
      ...(bridge?.sourceName ? { oracleIrSourceName: bridge.sourceName } : {}),
      ...(bridge?.effectProgramMutation ? { effectProgramMutation: true } : { oracleIrReplayMutation: true }),
    });
  }
}

export function persistRemovedDelayedTriggersFromOracleIR(
  ctx: GameContext,
  removed: readonly any[],
  bridge?: { sourceId?: string; sourceName?: string },
): void {
  for (const entry of removed) {
    const id = String(entry?.id || '').trim();
    if (!id) continue;
    appendDelayedTriggerEvent(ctx, {
      effectType: 'removeDelayedTrigger',
      triggerId: id,
      ...(bridge?.sourceId ? { oracleIrSourceId: bridge.sourceId } : {}),
      ...(bridge?.sourceName ? { oracleIrSourceName: bridge.sourceName } : {}),
      oracleIrReplayMutation: true,
    });
  }
}
