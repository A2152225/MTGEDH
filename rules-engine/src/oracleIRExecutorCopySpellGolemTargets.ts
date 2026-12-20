/**
 * Origin parent: rules-engine/src/oracleIRExecutorCopySpellSupport.ts
 * Cluster: copy count and distinct targets for "for each other Golem that spell could target".
 * Public: resolveOtherGolemCopyCouldTargetCount, listOtherGolemCopyTargets
 * Leaf must not import oracleIRExecutorCopySpellSupport.ts.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { cardHasCreatureType } from '../../shared/src/creatureTypes';

function permanentIsGolem(permanent: any): boolean {
  const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '');
  const oracle = String(permanent?.card?.oracle_text || permanent?.oracle_text || '');
  return cardHasCreatureType(typeLine, oracle, 'Golem');
}

type CopyStep = Extract<OracleEffectStep, { kind: 'copy_spell' }>;

function normalizeTargetId(target: unknown): string {
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    return String((target as { id?: string }).id || '').trim();
  }
  return String(target || '').trim();
}

export function isOtherGolemCopyCouldTargetReference(raw: string): boolean {
  return /for each other golem that spell could target/.test(String(raw || '').toLowerCase());
}

export function listOtherGolemCopyTargets(
  state: GameState,
  currentTargetIds: ReadonlySet<string>,
): string[] {
  const eligible: string[] = [];
  for (const permanent of state.battlefield || []) {
    const id = String((permanent as any)?.id || '').trim();
    if (!id || currentTargetIds.has(id)) continue;
    if ((permanent as any)?.faceDown) continue;
    if (!permanentIsGolem(permanent)) continue;
    eligible.push(id);
  }
  return eligible;
}

export function resolveOtherGolemCopyCouldTargetCount(
  state: GameState,
  controllerId: PlayerID,
  step: CopyStep,
  ctx: OracleIRExecutionContext | undefined,
  resolveTargetStackItem: (args: {
    state: GameState;
    step: CopyStep;
    ctx: OracleIRExecutionContext;
  }) => { stackItem?: any },
): number | undefined {
  if (step.copies?.kind !== 'reference_amount') return undefined;
  const raw = String(step.copies.raw || '').trim().toLowerCase();
  if (!isOtherGolemCopyCouldTargetReference(raw)) return undefined;

  const targetResolution = resolveTargetStackItem({
    state,
    step,
    ctx: ctx || { controllerId },
  });
  const targetStackItem = targetResolution.stackItem;
  if (!targetStackItem) return 0;
  const currentTargetIds = new Set<string>(
    (Array.isArray(targetStackItem?.targets) ? targetStackItem.targets : [])
      .map(normalizeTargetId)
      .filter(Boolean),
  );
  return listOtherGolemCopyTargets(state, currentTargetIds).length;
}
