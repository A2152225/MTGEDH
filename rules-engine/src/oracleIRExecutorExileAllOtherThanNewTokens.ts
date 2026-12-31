/**
 * "Create a token ... Then exile all other <tokens/creatures> ..." (Abyssal Harvester, Faerie Artisans):
 * "other" excludes the tokens this same resolution just created, as "destroy all other creatures" does
 * for Martial Coup. Older matching permanents are still exiled.
 * Public entry: tryExileAllOtherThanNewTokens.
 */
import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { annotateBattlefieldExilesWithSource } from './oracleIRExecutorBattlefieldAnnotateExiles';
import { buildExileBattlefieldAppliedMetadata } from './oracleIRExecutorBattlefieldExileMetadataHelpers';
import { finalizeBattlefieldRemoval } from './oracleIRExecutorBattlefieldOps';
import { oracleIrBattlefieldRemovalOptions } from './oracleIRExecutorBattlefieldRemovalHelpers';
import { resolveMassBattlefieldSelector } from './oracleIRExecutorMassBattlefieldSelectorResolver';

export function tryExileAllOtherThanNewTokens(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | null {
  const text = String((step.target as any)?.text || '').trim();
  if (!/^all other\s+/i.test(text) || /\b(?:cards?|spells?|graveyards?|hands?|librar(?:y|ies))\b/i.test(text)) return null;
  const c = ctx as any;
  const recent = new Set(
    [...(Array.isArray(c.lastCreatedTokenIds) ? c.lastCreatedTokenIds : []),
      ...(Array.isArray(c.lastMovedBattlefieldPermanentIds) ? c.lastMovedBattlefieldPermanentIds : [])]
      .map((id: unknown) => String(id || '').trim()).filter(Boolean),
  );
  if (recent.size === 0) return null;
  const battlefield = (state.battlefield || []) as BattlefieldPermanent[];
  const spared = new Set(battlefield.filter((p: any) => p?.isToken && recent.has(String(p.id))).map((p) => String(p.id)));
  if (spared.size === 0) return null;
  const matches = resolveMassBattlefieldSelector(state, text, ctx);
  if (!matches) return null;
  const toRemove = matches.filter((p) => !spared.has(String(p.id)));
  if (toRemove.length === 0) return { applied: true, state, log: ['No other matching permanents to exile'] };
  const removedIds = new Set<string>(toRemove.map((p) => p.id));
  const kept = battlefield.filter((p) => !removedIds.has(p.id));
  const result = finalizeBattlefieldRemoval(state, toRemove, removedIds, kept, 'exile', 'exiled', oracleIrBattlefieldRemovalOptions(ctx, 'exile'));
  return {
    applied: true,
    state: annotateBattlefieldExilesWithSource(result.state, toRemove, ctx),
    log: result.log,
    ...buildExileBattlefieldAppliedMetadata(toRemove),
  };
}
