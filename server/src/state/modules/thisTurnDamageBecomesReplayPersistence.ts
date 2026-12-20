/**
 * Origin parent: oracleIrServerApplyReplayDiffPersist.ts / effectProgramStateDiffPersistence.ts
 * Cluster: persist this-turn lastingEffects.damageBecomesIfAtLeast stamps
 *   (Equal Treatment) so later damage still replaces after reload.
 * Public: persistThisTurnDamageBecomesFromOracleIR
 */

import type { OracleIRExecutionResult } from '../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../context.js';
import { appendEvent } from '../../db/index.js';
import { debugWarn } from '../../utils/debug.js';

export function persistThisTurnDamageBecomesFromOracleIR(
  ctx: GameContext,
  result: Pick<OracleIRExecutionResult, 'appliedSteps'> | { appliedSteps?: readonly { kind?: string }[] },
  state: any,
  bridge?: {
    sourceId?: string;
    sourceName?: string;
    oracleIrReplayMutation?: boolean;
    effectProgramMutation?: boolean;
  },
): void {
  if ((ctx as any).isReplaying) return;
  const granted = (result.appliedSteps || []).some((step) => step.kind === 'grant_static_ability');
  if (!granted) return;
  const sourceName = String(bridge?.sourceName || '').trim();
  const effects = Array.isArray(state?.lastingEffects) ? state.lastingEffects : [];
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;

  for (const entry of effects) {
    if (String(entry?.type || '') !== 'damageBecomesIfAtLeast') continue;
    if (sourceName && String(entry?.source || '').trim() && String(entry?.source || '').trim() !== sourceName) continue;
    try {
      appendEvent(
        gameId,
        Number((ctx as any).seq?.value ?? (ctx as any).seq ?? (ctx.state as any)?.seq ?? 0),
        'executeEffect',
        {
          effectType: 'stampLastingEffect',
          entry,
          ...(bridge?.sourceId ? { oracleIrSourceId: bridge.sourceId } : {}),
          ...(bridge?.sourceName ? { oracleIrSourceName: bridge.sourceName } : {}),
          ...(bridge?.effectProgramMutation
            ? { effectProgramMutation: true }
            : { oracleIrReplayMutation: true }),
        },
      );
      if (typeof (ctx as any).bumpSeq === 'function') {
        (ctx as any).bumpSeq();
      }
    } catch (err) {
      debugWarn(1, '[OracleIR] appendEvent(executeEffect stampLastingEffect) failed:', err);
    }
  }
}
