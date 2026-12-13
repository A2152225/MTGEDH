/**
 * Replay mutations for permanents a step removed from the battlefield when the step result named none.
 * Origin parent: oracleIRExecutorMainLoop.ts (applyHandledStepResult) via oracleIRReplayMutations.ts.
 * Cluster: "Exile target creature", "Return target permanent to its owner's hand" and similar move_zone / exile / destroy / sacrifice
 *   steps report lastMovedCards but no permanent ids, so collectReplayMutationsFromAppliedStep saved nothing and a
 *   reload put the permanent back.
 * Public entry symbols: collectBattlefieldDepartureReplayMutations, collectDepartureReplayMutations (also zone
 *   moves, see oracleIRReplayZoneDepartures.ts).
 *
 * It compares the battlefield before and after the step and records where each departed card actually landed
 * (committed destination, so replacement effects are not re-run on replay).
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import { buildBattlefieldRemovalReplayMutations, type OracleIRReplayMutation } from './oracleIRReplayMutations';
import { collectZoneDepartureReplayMutations, type ZonesBeforeStep } from './oracleIRReplayZoneDepartures';

/** Step kind -> committed action tag. destroy/sacrifice normally carry their own mutations; this is the safety net. */
const DEPARTURE_ACTIONS: Readonly<Record<string, 'move' | 'destroy' | 'sacrifice'>> = {
  move_zone: 'move',
  exile: 'move',
  destroy: 'destroy',
  sacrifice: 'sacrifice',
};

export function collectBattlefieldDepartureReplayMutations(
  step: OracleEffectStep,
  before: GameState,
  after: GameState,
): OracleIRReplayMutation[] {
  const action = DEPARTURE_ACTIONS[step.kind];
  if (!action) return [];
  const remaining = new Set((after.battlefield || []).map((perm: any) => String(perm?.id || '')));
  const departed = (before.battlefield || []).filter((perm: any) => perm && !remaining.has(String(perm.id || '')));
  if (departed.length === 0) return [];
  return buildBattlefieldRemovalReplayMutations(departed, { before, after, action });
}

/** Net for steps that report no replay mutations: battlefield departures first, then card moves between library, hand, graveyard and exile. */
export function collectDepartureReplayMutations(
  step: OracleEffectStep,
  before: GameState,
  after: GameState,
  zonesBefore: ZonesBeforeStep,
): OracleIRReplayMutation[] {
  return [
    ...collectBattlefieldDepartureReplayMutations(step, before, after),
    ...collectZoneDepartureReplayMutations(zonesBefore, after),
  ];
}
