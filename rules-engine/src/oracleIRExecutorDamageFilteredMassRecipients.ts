/**
 * Filtered battlefield descriptors as mass damage recipients.
 *
 * mergeFilteredBattlefieldSelector describes every compound phrase ("each untapped creature",
 * "each Human creature") as types ['permanent'] plus a descriptor. The damage handler only accepts
 * damageable types, so those phrases are deferred to the established damage fallbacks and, when none
 * of them applies, resolved here from the descriptor itself.
 *
 * Public entries: parseDamageBattlefieldSelector, tryApplyFilteredMassDamage.
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  normalizeRepeatedEachAllInList,
  parseSimpleBattlefieldSelector,
  type SimpleBattlefieldSelector,
} from './oracleIRExecutorBattlefieldParser';
import {
  permanentMatchesFilteredBattlefieldDescriptor,
  type FilteredBattlefieldDescriptor,
} from './oracleIRFilteredBattlefieldDescriptors';
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';

type DealDamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;
type BoundResult = {
  readonly applied: boolean; readonly state?: GameState; readonly log?: readonly string[];
  readonly count?: number; readonly excessDamageDealtThisWay?: number; readonly lastDamagedBattlefieldPermanentIds?: readonly string[];
};

const DAMAGEABLE_TYPES = ['creature', 'planeswalker', 'battle'];
const id = (value: unknown) => String(value || '').trim();

/** The established selector for a damage recipient; filtered descriptors are left to the fallback chain. */
export function parseDamageBattlefieldSelector(text: string): SimpleBattlefieldSelector | null {
  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text });
  return selector?.filteredDescriptor ? null : selector;
}

function namesDamageableGroup(descriptor: FilteredBattlefieldDescriptor): boolean {
  return descriptor.alternatives.length > 0 && descriptor.alternatives.every((alternative) =>
    alternative.some((term) => DAMAGEABLE_TYPES.includes(term) || term.startsWith('creaturetype:')));
}

export function tryApplyFilteredMassDamage(args: {
  readonly state: GameState;
  readonly step: DealDamageStep;
  readonly ctx: OracleIRExecutionContext;
  readonly amount: number | null;
  readonly applyBoundTarget: (state: GameState, step: DealDamageStep, ctx: OracleIRExecutionContext) => BoundResult;
}) {
  const { state, step, ctx, amount } = args;
  const target = step.target as any;
  if (target?.kind !== 'raw' || amount === null) return null;
  const text = normalizeRepeatedEachAllInList(String(target.text || '').trim());
  if (/^target\b/i.test(text)) return null;
  const selector = parseSimpleBattlefieldSelector({ kind: 'raw', text });
  const descriptor = selector?.filteredDescriptor;
  if (!selector || !descriptor) return null;
  if (!namesDamageableGroup(descriptor)) {
    return {
      applied: false as const,
      message: 'Skipped deal damage (unsupported permanent types): ' + step.raw,
      reason: 'unsupported_permanent_types' as const,
    };
  }

  const controller = id(ctx.controllerId);
  const battlefield = (state.battlefield || []) as any[];
  const recipients = battlefield.filter((perm) => {
    if (!perm || perm.phasedOut) return false;
    if (!DAMAGEABLE_TYPES.some((type) => hasExecutorClass(perm, type))) return false;
    if (selector.excludeSourceId && id(ctx.sourceId) && id(perm.id) === id(ctx.sourceId)) return false;
    if (selector.controllerFilter === 'you' && id(perm.controller) !== controller) return false;
    if (selector.controllerFilter === 'opponents' && (!id(perm.controller) || id(perm.controller) === controller)) return false;
    return permanentMatchesFilteredBattlefieldDescriptor(perm, descriptor, battlefield, state);
  }).map((perm) => id(perm.id)).filter(Boolean);

  const { whereX: _whereX, ...rest } = step as DealDamageStep & { whereX?: unknown };
  let working = state;
  const log: string[] = [];
  const damaged: string[] = [];
  let total = 0;
  let excess = 0;
  for (const recipient of recipients) {
    if (amount <= 0) break;
    const perTargetCtx = {
      ...ctx,
      selectorContext: { ...(ctx.selectorContext || {}), chosenObjectIds: undefined, targetPlayerId: undefined, targetPermanentId: recipient },
      targetPlayerId: undefined,
      targetPermanentId: recipient,
    } as OracleIRExecutionContext;
    const result = args.applyBoundTarget(working, {
      ...rest, target: { kind: 'raw', text: 'any target' }, amount: { kind: 'number', value: amount },
    } as DealDamageStep, perTargetCtx);
    if (!result.applied || !result.state) continue;
    working = result.state;
    log.push(...(result.log || []));
    total += Number(result.count) || 0;
    excess += Number(result.excessDamageDealtThisWay) || 0;
    damaged.push(...(result.lastDamagedBattlefieldPermanentIds || []));
  }
  if (recipients.length === 0) log.push('No recipients match: ' + step.raw);
  return {
    applied: true as const,
    state: working,
    log,
    count: total,
    excessDamageDealtThisWay: excess,
    ...(damaged.length > 0 ? { lastDamagedBattlefieldPermanentIds: damaged } : {}),
  };
}
