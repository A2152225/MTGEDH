/**
 * rules-engine/src/oracleIRExecutorCombatRoleSacrifice.ts
 *
 * Cluster: "each blocking creature is sacrificed by its controller" / "each blocked creature is sacrificed by
 * its controller" (Tide of War). parseSacrificeWhat does not know combat-role selectors, so the sacrifice step
 * reported an unsupported object selector. Each matching creature is sacrificed by its own controller.
 * Public: tryApplyCombatRoleSacrificeStep
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { sacrificeStepResult } from './oracleIRExecutorBattlefieldSacrificeStepResult';

function isBlocking(perm: any): boolean {
  return Array.isArray(perm?.blocking) ? perm.blocking.length > 0 : Boolean(perm?.blocking || perm?.isBlocking);
}

function isBlocked(perm: any): boolean {
  return (Array.isArray(perm?.blockedBy) && perm.blockedBy.length > 0) || perm?.blocked === true || perm?.isBlocked === true;
}

export function tryApplyCombatRoleSacrificeStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'sacrifice' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const what = String((step.what as any)?.text || (step.what as any)?.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const match = what.match(/^(?:each|all) (blocking|blocked) creatures?(?: they control)?$/);
  if (!match) return null;
  const predicate = match[1] === 'blocking' ? isBlocking : isBlocked;
  const selected = ((state.battlefield || []) as any[]).filter((perm) => predicate(perm));
  if (selected.length === 0) {
    return { applied: true, state, log: ['No ' + match[1] + ' creatures to sacrifice: ' + step.raw] };
  }
  return sacrificeStepResult(ctx, state, selected as any);
}
