// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: sacrificeStepResult.
// Public entry: sacrificeStepResult.

import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { StepApplyResult } from './oracleIRExecutorBattlefieldStepTypes';
import { finalizeBattlefieldRemoval } from './oracleIRExecutorBattlefieldOps';
import { oracleIrBattlefieldRemovalOptions } from './oracleIRExecutorBattlefieldRemovalHelpers';
import { buildBattlefieldRemovalReplayMutations } from './oracleIRReplayMutations';
import { snapshotBattlefieldRemoval } from './oracleIRSnapshotFactory';
import { bridgedZoneStepResult } from './oracleIRStepLedgerRuntime';

export function sacrificeStepResult(
  ctx: OracleIRExecutionContext,
  state: GameState,
  candidates: readonly BattlefieldPermanent[],
  countedChoice = false,
): StepApplyResult {
  const snapshots = snapshotBattlefieldRemoval(ctx, state, candidates, 'sacrifice');
  const ids = new Set(candidates.map(p => p.id));
  const kept = (state.battlefield ?? []).filter(p => !ids.has(p.id));
  const result = finalizeBattlefieldRemoval(state, candidates, ids, kept, 'graveyard', 'sacrificed',
    oracleIrBattlefieldRemovalOptions(ctx, 'sacrifice'));

  // Include tokens and redirected deaths; exclude deferred/prevented moves.
  // Never count unrelated departures or the cards paid when casting.
  const remaining = new Set(result.state.battlefield.map(p => p.id));
  const committedSubjects = snapshots.filter(s => !remaining.has(s.objectId));
  const lastSacrificedPermanents = committedSubjects.map(s => ({
    id: s.objectId, name: s.name, owner: s.ownerId, controller: s.controllerId, typeLine: s.typeLine,
    power: s.power, toughness: s.toughness, manaValue: s.manaValue, colors: s.colors,
  }));
  const power = committedSubjects.reduce((sum, s) => sum + (s.types.includes('creature') ? s.power ?? 0 : 0), 0);
  return bridgedZoneStepResult(ctx, {
    applied: true as const, ...result, committedSubjects,
    // A fixed sacrifice keeps "that much" pointing at the number the text already named (die roll, X).
    ...(countedChoice ? { count: committedSubjects.length } : {}),
    lastSacrificedPermanents, lastSacrificedCreaturesPowerTotal: Math.max(0, power),
    ...(countedChoice ? {
      replayMutations: buildBattlefieldRemovalReplayMutations(candidates.filter(p => !remaining.has(p.id)),
        { before: state, after: result.state, action: 'sacrifice' }),
    } : {}),
  });
}
