/**
 * Origin parent: rules-engine/src/oracleIRExecutorCopySpellSupport.ts
 * Cluster: copy count for "for each other permanent or player the spell [or ability] could target".
 * Public: resolveOtherPermanentOrPlayerCopyCouldTargetCount
 * Leaf must not import oracleIRExecutorCopySpellSupport.ts.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type CopyStep = Extract<OracleEffectStep, { kind: 'copy_spell' }>;

function normalizeTargetId(target: unknown): string {
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    return String((target as { id?: string }).id || '').trim();
  }
  return String(target || '').trim();
}

export function isOtherPermanentOrPlayerCopyCouldTargetReference(raw: string): boolean {
  return /for each other permanent or player the spell(?: or ability)? could target/.test(raw);
}

export function listOtherPermanentOrPlayerCopyTargets(
  state: GameState,
  controllerId: PlayerID,
  currentTargetIds: ReadonlySet<string>,
  validTargets: readonly unknown[],
): string[] {
  const eligible = new Set<string>();
  for (const target of validTargets) {
    const id = normalizeTargetId(target);
    if (id && !currentTargetIds.has(id)) eligible.add(id);
  }
  if (eligible.size === 0) {
    for (const permanent of state.battlefield || []) {
      const id = String((permanent as any)?.id || '').trim();
      if (id && !currentTargetIds.has(id)) eligible.add(id);
    }
    for (const player of state.players || []) {
      const id = String(player?.id || '').trim();
      if (!id || currentTargetIds.has(id)) continue;
      if ((player as any)?.spectator || (player as any)?.hasLost) continue;
      eligible.add(id);
    }
  }
  void controllerId;
  return [...eligible];
}

export function resolveOtherPermanentOrPlayerCopyCouldTargetCount(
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
  if (!isOtherPermanentOrPlayerCopyCouldTargetReference(raw)) return undefined;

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
  const validTargets = Array.isArray(targetStackItem?.copyRetargetValidTargets)
    ? targetStackItem.copyRetargetValidTargets
    : [];
  return listOtherPermanentOrPlayerCopyTargets(state, controllerId, currentTargetIds, validTargets).length;
}
