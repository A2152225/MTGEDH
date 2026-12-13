// Origin parent: rules-engine/src/oracleIRExecutorBattlefieldExileStep.ts (applyExileStep).
//
// "Exile two target nonartifact creatures" / "exile three target permanents you control" / "up to two other target
// creatures": counted battlefield targets were chosen when the spell or ability was put on the stack, so resolution
// uses the bound ids (selectorContext.chosenObjectIds) that still match the target descriptor instead of skipping the
// step as player_choice_required. No bound ids keeps the old gap so a prompt can still be opened; bound ids that no
// longer match mean every target is illegal and the instruction does nothing (CR 608.2b).
//
// Public entry symbols: resolveBoundCountedTargetPermanents, tryExileBoundCountedTargets

import type { BattlefieldPermanent, GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { annotateBattlefieldExilesWithSource } from './oracleIRExecutorBattlefieldAnnotateExiles';
import { buildExileBattlefieldAppliedMetadata } from './oracleIRExecutorBattlefieldExileMetadataHelpers';
import { finalizeBattlefieldRemoval, permanentMatchesSelector } from './oracleIRExecutorBattlefieldOps';
import { parseSimpleBattlefieldSelector } from './oracleIRExecutorBattlefieldParser';
import { oracleIrBattlefieldRemovalOptions } from './oracleIRExecutorBattlefieldRemovalHelpers';
import { bridgedZoneStepResult } from './oracleIRStepLedgerRuntime';

const COUNT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const COUNTED_TARGETS = /^(up to )?(one|two|three|four|five|six|seven|eight|nine|ten|\d+|x) (other )?target (.+)$/i;

function idOf(value: unknown): string {
  return String(value ?? '').trim();
}

/** Ids chosen as targets when the object was put on the stack. */
function explicitTargetIds(ctx: OracleIRExecutionContext): string[] {
  const any = ctx as any;
  const lists = [ctx.selectorContext?.chosenObjectIds, any.chosenObjectIds, any.targets, any.targetIds];
  const ids = lists.flatMap((list) => (Array.isArray(list) ? list.map(idOf) : []));
  return Array.from(new Set(ids.filter(Boolean)));
}

function singularDescriptor(text: string): string {
  return text
    .replace(/\b(creature|permanent|land|artifact|enchantment|planeswalker|battle|token)s\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Bound permanents for "N target <descriptor>" (N >= 2 or X, optionally "up to"); null when the text isn't a counted target
 * phrase, its descriptor isn't a simple battlefield selector, or nothing was bound.
 */
export function resolveBoundCountedTargetPermanents(
  battlefield: readonly BattlefieldPermanent[],
  targetText: string,
  ctx: OracleIRExecutionContext,
): BattlefieldPermanent[] | null {
  const match = String(targetText || '').replace(/[’]/g, "'").trim().match(COUNTED_TARGETS);
  if (!match) return null;
  const rawCount = match[2]!.toLowerCase();
  const count = rawCount === 'x' ? Number(ctx.xValue) : COUNT_WORDS[rawCount] ?? Number.parseInt(rawCount, 10);
  // Singular "up to one target" has its own handlers; compound or zone-qualified descriptors aren't battlefield-only.
  if (rawCount !== 'x' && !(count >= 2)) return null;
  if (/\b(?:target|from|cards?|and|or|each|among)\b/i.test(match[4]!)) return null;
  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text: 'target ' + singularDescriptor(match[4]!) });
  if (!selector) return null;
  const bound = explicitTargetIds(ctx);
  if (bound.length === 0) return null;
  const sourceId = idOf(ctx.sourceId);
  const picks = battlefield.filter((perm: any) => {
    const id = idOf(perm?.id);
    if (!bound.includes(id)) return false;
    if (match[3] && sourceId && id === sourceId) return false;
    return permanentMatchesSelector(perm, selector, ctx);
  });
  return Number.isFinite(count) && count > 0 ? picks.slice(0, count) : picks;
}

export function tryExileBoundCountedTargets(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile' }>,
  ctx: OracleIRExecutionContext,
  targetText: string,
): BattlefieldStepHandlerResult | null {
  const battlefield = [...((state.battlefield || []) as BattlefieldPermanent[])];
  const toRemove = resolveBoundCountedTargetPermanents(battlefield, targetText, ctx);
  if (!toRemove) return null;
  if (toRemove.length === 0) return { applied: true, state, log: ['Exile targets are illegal; nothing exiled: ' + step.raw] };
  const removedIds = new Set<string>(toRemove.map((perm) => perm.id));
  const kept = battlefield.filter((perm) => !removedIds.has(perm.id));
  const result = finalizeBattlefieldRemoval(state, toRemove, removedIds, kept, 'exile', 'exiled', oracleIrBattlefieldRemovalOptions(ctx, 'exile'));
  return bridgedZoneStepResult(ctx, {
    applied: true,
    state: annotateBattlefieldExilesWithSource(result.state, toRemove, ctx),
    log: result.log,
    ...buildExileBattlefieldAppliedMetadata(toRemove),
  });
}
