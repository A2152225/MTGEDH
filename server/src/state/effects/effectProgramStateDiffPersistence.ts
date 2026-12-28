// server/src/state/effects/effectProgramStateDiffPersistence.ts
// Origin parent: effectProgramResolutionService.ts (continueEffectProgramResolution).
// Cluster: before/after replay diffs for Effect Program runs, matching the ones
//   applyOracleIRStepsOnServer saves for plain IR passes.
// Public entry symbols: snapshotEffectProgramReplayBaseline, persistEffectProgramStateDiffs.
//
// An Effect Program run only saved its explicit replayMutations, so damage to
// players, lifelink, battlefield counters, permanent patches, poison and energy
// made after a choice resumed were lost on reload.

import type { OracleIRCommandExecutionEvent } from '../../../../rules-engine/src/effectProgramOracleRunner.js';
import type { OracleIRExecutionResult } from '../../../../rules-engine/src/oracleIRExecutionTypes.js';
import type { GameContext } from '../context.js';
import type { EffectProgramOracleIrBridgeConfig } from '../modules/oracleIrEffectProgramBridge.js';
import { snapshotBattlefieldCounters } from '../modules/oracleIrServerZoneSync-handlers/oracleIrServerMillCounterPreparedSync.js';
import {
  persistBattlefieldPermanentPatchesFromOracleIR,
  snapshotBattlefieldPermanentReplayPatches,
  type BattlefieldPermanentReplayPatch,
} from './battlefieldPermanentReplayPersistence.js';
import {
  persistCounterDiffsFromOracleIR,
  persistDamageShieldDiff,
  persistLifeDiffsFromOracleIR,
  persistManaPoolDiffsFromOracleIR,
  persistPlayerCounterDiffsFromOracleIR,
  snapshotDamageShields,
  snapshotPlayerCounterTotals,
  snapshotPlayerLifeTotals,
  snapshotPlayerManaPools,
  type PlayerManaPoolSnapshot,
} from './effectProgramReplayMutationPersistence.js';
import {
  persistDelayedTriggerDiffsFromOracleIR,
  snapshotDelayedTriggerIds,
} from '../modules/oracleIrDelayedTriggerReplayPersistence.js';
import { persistThisTurnDamageBecomesFromOracleIR } from '../modules/thisTurnDamageBecomesReplayPersistence.js';
import { persistExtraCombatDiffsFromOracleIR } from '../modules/extraCombatReplayPersistence.js';

export interface EffectProgramReplayBaseline {
  readonly counters: Map<string, Record<string, number>>;
  readonly permanentPatches: Map<string, BattlefieldPermanentReplayPatch>;
  readonly damageShields: string;
  readonly life: Map<string, number>;
  readonly playerCounters: Map<string, Record<string, number>>;
  readonly mana: Map<string, PlayerManaPoolSnapshot>;
  readonly delayedTriggerIds: Set<string>;
}

export function snapshotEffectProgramReplayBaseline(state: any): EffectProgramReplayBaseline {
  return {
    counters: snapshotBattlefieldCounters(state || {}),
    permanentPatches: snapshotBattlefieldPermanentReplayPatches(state || {}),
    damageShields: snapshotDamageShields(state || {}),
    life: snapshotPlayerLifeTotals(state || {}),
    playerCounters: snapshotPlayerCounterTotals(state || {}),
    mana: snapshotPlayerManaPools(state || {}),
    delayedTriggerIds: snapshotDelayedTriggerIds(state || {}),
  };
}

export function persistEffectProgramStateDiffs(
  ctx: GameContext,
  baseline: EffectProgramReplayBaseline,
  state: any,
  events: readonly unknown[],
  bridge?: EffectProgramOracleIrBridgeConfig,
): void {
  if ((ctx as any).isReplaying || !state) return;

  const replayMutations = events.flatMap((event) => {
    const typed = event as Partial<OracleIRCommandExecutionEvent> | null;
    if (!typed || typed.type !== 'oracle_ir_execution' || !typed.execution) return [];
    return [...(typed.execution.replayMutations || [])];
  });
  const mutationBridge = {
    sourceId: String(bridge?.sourceId || bridge?.irCtx?.sourceId || '').trim() || undefined,
    sourceName: String(bridge?.sourceName || bridge?.irCtx?.sourceName || '').trim() || undefined,
    effectProgramMutation: true,
  };

  persistCounterDiffsFromOracleIR(ctx, baseline.counters, state, mutationBridge);
  persistBattlefieldPermanentPatchesFromOracleIR(ctx, baseline.permanentPatches, state, mutationBridge);
  persistDamageShieldDiff(ctx, baseline.damageShields, state, mutationBridge);
  persistLifeDiffsFromOracleIR(
    ctx,
    baseline.life,
    state,
    { replayMutations } as unknown as OracleIRExecutionResult,
    mutationBridge,
  );
  persistPlayerCounterDiffsFromOracleIR(ctx, baseline.playerCounters, state, mutationBridge);
  persistManaPoolDiffsFromOracleIR(ctx, baseline.mana, state, mutationBridge);
  persistDelayedTriggerDiffsFromOracleIR(ctx, baseline.delayedTriggerIds, state, mutationBridge);
  persistThisTurnDamageBecomesFromOracleIR(
    ctx,
    {
      appliedSteps: events.flatMap((event) => {
        const typed = event as Partial<OracleIRCommandExecutionEvent> | null;
        if (!typed || typed.type !== 'oracle_ir_execution' || !typed.execution) return [];
        return [...(typed.execution.appliedSteps || [])];
      }),
    },
    state,
    mutationBridge,
  );
  persistExtraCombatDiffsFromOracleIR(
    ctx,
    {
      appliedSteps: events.flatMap((event) => {
        const typed = event as Partial<OracleIRCommandExecutionEvent> | null;
        if (!typed || typed.type !== 'oracle_ir_execution' || !typed.execution) return [];
        return [...(typed.execution.appliedSteps || [])];
      }),
    },
    mutationBridge,
  );
}
