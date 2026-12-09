// Origin: oracleIRExecutorSpecialTargetHandlers.ts
// Cluster: singular "exile another creature you control" (Yannik, Scavenging Sentinel).
// "another" is one other creature, not every other creature you control.
// Public entry: tryExileAnotherCreatureYouControl.

import type { GameState, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { normalizeExileTargetReferenceText } from './oracleIRExecutorBattlefieldExileZoneHelpers';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';
import {
  collectBoundIds,
  exileBattlefieldPermanents,
  type SpecialTargetStepResult,
} from './oracleIRExecutorSpecialTargetOps';

export function tryExileAnotherCreatureYouControl(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile' }>,
  ctx: OracleIRExecutionContext,
): SpecialTargetStepResult | null {
  const text = normalizeExileTargetReferenceText(
    String((step.target as { text?: string })?.text || step.raw || ''),
  ).toLowerCase();
  if (text !== 'another creature you control') return null;

  const controllerId = String(ctx.controllerId || '').trim();
  const sourceId = String(ctx.sourceId || '').trim();
  const candidates = ((state.battlefield || []) as BattlefieldPermanent[]).filter((perm) => {
    const id = String((perm as { id?: string })?.id || '').trim();
    if (!id || id === sourceId) return false;
    const controller = String((perm as { controller?: string; controllerId?: string })?.controller
      || (perm as { controllerId?: string })?.controllerId
      || '').trim();
    if (controllerId && controller !== controllerId) return false;
    return /\bcreature\b/.test(getExecutorTypeLineLower(perm));
  });
  const bound = new Set(collectBoundIds(ctx));
  const chosen = candidates.filter((perm) => bound.has(String((perm as { id?: string })?.id || '').trim()));
  const pick = chosen.length === 1
    ? chosen
    : chosen.length === 0 && candidates.length === 1
      ? candidates
      : [];
  if (pick.length === 1) {
    return exileBattlefieldPermanents(state, pick, ctx, 'another creature you control');
  }
  if (candidates.length === 0) {
    return { applied: true, state, log: ['No other creature you control to exile'] };
  }
  return {
    applied: false,
    message: `Skipped exile (choose another creature you control): ${step.raw}`,
    reason: 'player_choice_required',
    options: { classification: 'player_choice' },
  };
}
