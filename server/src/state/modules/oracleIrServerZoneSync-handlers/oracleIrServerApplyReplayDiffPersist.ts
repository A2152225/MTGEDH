// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerApplyReplayDiffPersist.ts
// Origin parent: oracleIrServerApplyOnServer.ts
// Cluster moved: after-apply replay diffs (counters, permanent patches, explicit
//   IR mutations, damage shields, life, player counters, temporary ETB windows).
// Public entry symbols: persistOracleIrApplyReplayDiffs.
// Leaf must not import oracleIrServerApplyOnServer.ts or the handlers index.

import type { OracleIRExecutionContext, OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import type { BattlefieldPermanentReplayPatch } from '../../effects/battlefieldPermanentReplayPersistence.js';
import {
  persistBattlefieldPermanentPatchesFromOracleIR,
} from '../../effects/battlefieldPermanentReplayPersistence.js';
import {
  persistCounterDiffsFromOracleIR,
  persistDamageShieldDiff,
  persistLifeDiffsFromOracleIR,
  persistOracleIrReplayMutationsFromExecution,
  persistPlayerCounterDiffsFromOracleIR,
  persistTemporaryEtbWindowsFromOracleIR,
  persistManaPoolDiffsFromOracleIR,
  type PlayerManaPoolSnapshot,
} from '../../effects/effectProgramReplayMutationPersistence.js';
import { persistDelayedTriggerDiffsFromOracleIR } from '../oracleIrDelayedTriggerReplayPersistence.js';
import { persistThisTurnDamageBecomesFromOracleIR } from '../thisTurnDamageBecomesReplayPersistence.js';
import { persistExtraCombatDiffsFromOracleIR } from '../extraCombatReplayPersistence.js';

export function persistOracleIrApplyReplayDiffs(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  irCtx: OracleIRExecutionContext,
  params: { compoundResume?: boolean } | undefined,
  countersBefore: Map<string, Record<string, number>>,
  permanentPatchesBefore: Map<string, BattlefieldPermanentReplayPatch>,
  shieldsBefore: string,
  lifeBefore: Map<string, number>,
  playerCountersBefore: Map<string, Record<string, number>>,
  manaBefore: Map<string, PlayerManaPoolSnapshot>,
  delayedTriggerIdsBefore?: Set<string>,
): void {
  if (!(ctx as any).isReplaying) {
    const counterBridge = {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
      ...(params?.compoundResume ? { compoundResume: true } : {}),
    };
    persistCounterDiffsFromOracleIR(ctx, countersBefore, state, counterBridge, { result, mode: 'exclude' });
    const mutationBridge = { ...counterBridge, sourceName: String(irCtx.sourceName || '').trim() || undefined };
    // Zone entries first so a same-pass characteristic patch finds the permanent.
    persistOracleIrReplayMutationsFromExecution(ctx, result, mutationBridge);
    persistBattlefieldPermanentPatchesFromOracleIR(ctx, permanentPatchesBefore, state, mutationBridge);
    persistDamageShieldDiff(ctx, shieldsBefore, state, mutationBridge);
    // Counters on tokens this pass created go after their createToken events.
    persistCounterDiffsFromOracleIR(ctx, countersBefore, state, counterBridge, { result, mode: 'only' });
    persistLifeDiffsFromOracleIR(ctx, lifeBefore, state, result, {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || undefined,
    });
    persistPlayerCounterDiffsFromOracleIR(ctx, playerCountersBefore, state, {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || undefined,
    });
    persistManaPoolDiffsFromOracleIR(ctx, manaBefore, state, {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || undefined,
    });
    persistTemporaryEtbWindowsFromOracleIR(ctx, result, state, {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || undefined,
    });
    persistThisTurnDamageBecomesFromOracleIR(ctx, result, state, {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || undefined,
    });
    if (delayedTriggerIdsBefore) {
      persistDelayedTriggerDiffsFromOracleIR(ctx, delayedTriggerIdsBefore, state, {
        sourceId: String(irCtx.sourceId || '').trim() || undefined,
        sourceName: String(irCtx.sourceName || '').trim() || undefined,
      });
    }
    persistExtraCombatDiffsFromOracleIR(ctx, result, {
      sourceId: String(irCtx.sourceId || '').trim() || undefined,
      sourceName: String(irCtx.sourceName || '').trim() || undefined,
    });
  }
}
