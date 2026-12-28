/**
 * Origin parent: oracleIrServerApplyReplayDiffPersist.ts / effectProgramStateDiffPersistence.ts
 * Cluster: persist IR `add_extra_combat` so reload restores Own the Day extra combats.
 * Public: persistExtraCombatDiffsFromOracleIR
 *
 * Live IR already wrote extraCombats onto state. This only appends scheduleExtraCombat
 * events; replay's applyEvent calls recordExtraCombat.
 */

import type { GameContext } from '../context.js';
import { appendEvent } from '../../db/index.js';

export function persistExtraCombatDiffsFromOracleIR(
  ctx: GameContext,
  result: { appliedSteps?: readonly { kind?: string; followedByAdditionalMain?: boolean; count?: number | string }[] } | null | undefined,
  bridge?: { sourceId?: string; sourceName?: string; effectProgramMutation?: boolean },
): void {
  if ((ctx as any).isReplaying) return;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;
  const steps = Array.isArray(result?.appliedSteps) ? result!.appliedSteps! : [];
  for (const step of steps) {
    if (String(step?.kind || '') !== 'add_extra_combat') continue;
    const count = Math.max(1, Math.floor(Number(step.count ?? 1) || 1));
    for (let i = 0; i < count; i += 1) {
      appendEvent(
        gameId,
        Number((ctx as any).seq?.value ?? (ctx as any).seq ?? (ctx.state as any)?.seq ?? 0),
        'scheduleExtraCombat',
        {
          source: String(bridge?.sourceName || bridge?.sourceId || 'Unknown'),
          untapAttackers: false,
          ...(step.followedByAdditionalMain === true ? { followedByAdditionalMain: true } : {}),
          oracleIrReplayMutation: true,
          ...(bridge?.effectProgramMutation === true ? { effectProgramMutation: true } : {}),
        },
      );
      if (typeof (ctx as any).bumpSeq === 'function') (ctx as any).bumpSeq();
    }
  }
}
