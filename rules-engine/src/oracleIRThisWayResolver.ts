import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readStepSubjects } from './oracleIRResolutionSlots';
import type {
  OracleIRScalarOutcome,
  RuntimeObjectSnapshot,
  ThisWayReference,
  ThisWaySubjectFilter,
  ThisWayTrait,
} from './oracleIRTransitionTypes';

export const outcomeProducer = {
  sacrificed: 'sacrifice',
  destroyed: 'destroy',
  milled: 'mill',
} as const;

// A shared destination does not make discard a producer of "milled this way".
export function committedProducerIndex(ctx: OracleIRExecutionContext, kind: string, explicit?: number) {
  if (explicit !== undefined) {
    // Fragments parsed per sentence bind the antecedent locally; when several abilities are
    // concatenated without relocation the explicit index can point at an unrelated step
    // (Dig Deep: index 0 is "Choose target creature", not the mill). Trust it only when the
    // recorded applied kind matches; otherwise search back for the committed producer.
    const recorded = ctx.appliedStepKinds?.get(explicit);
    if (recorded === kind) return explicit;
    if (recorded === undefined) {
      for (let i = (ctx.currentStepIndex ?? 0) - 1; i >= 0; i--) {
        if (ctx.appliedStepKinds?.get(i) === kind) return i;
      }
      return explicit;
    }
  }
  for (let i = (ctx.currentStepIndex ?? 0) - 1; i >= 0; i--) {
    if (ctx.appliedStepKinds?.get(i) === kind) return i;
  }
  return null;
}

/** Undefined delegates an unbound/unsupported clause; null is a missing bound result. */
export function evaluateCommittedPredicate(raw: string, ctx: OracleIRExecutionContext, explicit?: number) {
  if (!raw.endsWith('this way')) return;
  const scalar = /^(no |any )?(life|damage) (?:is|was) (lost|gained|dealt) this way$/.exec(raw);
  if (scalar) {
    if ((scalar[2] === 'damage') !== (scalar[3] === 'dealt')) return;
    const scalarKind = scalar[3] === 'lost' ? 'lose_life' : scalar[3] === 'gained' ? 'gain_life' : 'deal_damage';
    const index = committedProducerIndex(ctx, scalarKind, explicit);
    if (index === null) return;
    const value = resolveScalarOutcome({ scalarKind, antecedentStepIndex: index }, ctx);
    return value === null ? null : scalar[1] === 'no ' ? value === 0 : value > 0;
  }
  const object = /^(a|an|no|one or more) (creature|permanent|artifact|land|enchantment|planeswalker|battle|nonland|noncreature|card)s?(?: cards?)?( you controlled)? (?:is|are|was|were) (milled|destroyed|sacrificed) this way$/.exec(raw);
  if (!object) return;
  const [, quantifier, type, controlled, verb] = object;
  const outputRole = verb as keyof typeof outcomeProducer;
  const index = committedProducerIndex(ctx, outcomeProducer[outputRole], explicit);
  if (index === null) return;
  const count = resolveThisWayTrait({
    binding: 'this_way', outputRole, antecedentStepIndex: index, aggregation: 'count', trait: 'object',
    subjectFilter: {
      ...(controlled && { controllerId: ctx.controllerId }),
      ...(type !== 'permanent' && type !== 'card' && {
        typeLineMatch: type.startsWith('non') ? { excludes: [type.slice(3)] } : { includes: [type] },
      }),
    },
  }, ctx);
  return count === null ? null : quantifier === 'no' ? count === 0 : count > 0;
}

export interface ScalarReference {
  readonly antecedentStepIndex: number;
  readonly scalarKind: OracleIRScalarOutcome['kind'];
  readonly playerId?: string;
  readonly multiplier?: number;
}

export function resolveScalarOutcome(ref: ScalarReference, ctx: OracleIRExecutionContext): number | null {
  const index = ref.antecedentStepIndex;
  const record = ctx.scalarOutcomes?.[index];
  if (index < 0 || (ctx.currentStepIndex !== undefined && index >= ctx.currentStepIndex)
    || record?.kind !== ref.scalarKind || ctx.appliedStepKinds?.get(index) !== ref.scalarKind) return null;
  if (ref.playerId && !record.byPlayer) return null;
  const value = ref.playerId ? record.byPlayer?.[ref.playerId] ?? 0 : record.total;
  return value * (ref.multiplier ?? 1);
}

export type ThisWaySnapshotCountFilter = Pick<ThisWaySubjectFilter, 'ownerId' | 'controllerId' | 'zone'> & {
  readonly typeIncludes?: string;
  readonly typeExcludes?: string;
};

export function collectFilteredStepSubjects(
  ctx: OracleIRExecutionContext,
  stepIndex: number,
  filter?: ThisWaySnapshotCountFilter,
): readonly RuntimeObjectSnapshot[] {
  if (!filter) return readStepSubjects(ctx, stepIndex) ?? [];
  const { typeIncludes, typeExcludes, ...scope } = filter;
  return readStepSubjects(ctx, stepIndex, {
    ...scope,
    typeLineMatch: {
      includes: typeIncludes ? [typeIncludes] : [],
      excludes: typeExcludes ? [typeExcludes] : [],
    },
  }) ?? [];
}

export function resolveSnapshotCountAtAntecedent(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
  filter?: ThisWaySnapshotCountFilter,
): number {
  return collectFilteredStepSubjects(ctx, antecedentStepIndex, filter).length;
}

export function resolveCardCountDiscardedThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number {
  return resolveSnapshotCountAtAntecedent(ctx, antecedentStepIndex);
}

export function resolveNonlandCountDiscardedThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number {
  return resolveSnapshotCountAtAntecedent(ctx, antecedentStepIndex, { typeExcludes: 'land' });
}

export function resolveCreatureCountExiledThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number {
  return resolveSnapshotCountAtAntecedent(ctx, antecedentStepIndex, { typeIncludes: 'creature' });
}

export function resolveGreatestPerPlayerDiscardCountThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number {
  const snapshots = readStepSubjects(ctx, antecedentStepIndex) ?? [];
  if (snapshots.length === 0) return 0;

  const countsByOwner = new Map<string, number>();
  for (const snap of snapshots) {
    const ownerId = String(snap.ownerId || '').trim();
    if (!ownerId) continue;
    countsByOwner.set(ownerId, (countsByOwner.get(ownerId) ?? 0) + 1);
  }

  if (countsByOwner.size === 0) return snapshots.length;
  return Math.max(...countsByOwner.values());
}

export function collectThisWaySubjects(
  ref: ThisWayReference,
  ctx: OracleIRExecutionContext,
): readonly RuntimeObjectSnapshot[] {
  return readBoundSubjects(ref, ctx) ?? [];
}

function readBoundSubjects(ref: ThisWayReference, ctx: OracleIRExecutionContext) {
  const index = ref.antecedentStepIndex;
  if (ref.outputRole) {
    if (ctx.currentStepIndex !== undefined && index >= ctx.currentStepIndex) return undefined;
    if (ctx.appliedStepKinds?.get(index) !== outcomeProducer[ref.outputRole]) return undefined;
    const recorded = readStepSubjects(ctx, index);
    if (!recorded || recorded.some(s => s.outputRole !== ref.outputRole)) return undefined;
  }
  return readStepSubjects(ctx, index, ref.subjectFilter);
}

export function resolveThisWayTrait(
  ref: ThisWayReference,
  ctx: OracleIRExecutionContext,
): number | null {
  const recorded = readBoundSubjects(ref, ctx);
  if (!recorded && ref.outputRole) return null;
  const value = aggregateSubjects(ref, recorded ?? []);
  return value === null ? null : value * (ref.multiplier ?? 1);
}

function aggregateSubjects(ref: ThisWayReference, subjects: readonly RuntimeObjectSnapshot[]): number | null {
  if (ref.aggregation === 'count') return subjects.length;
  if (subjects.length === 0) {
    return ref.outputRole && ref.aggregation === 'total' ? 0 : null;
  }

  const values = subjects
    .map((snap) => readTrait(snap, ref.trait))
    .filter((value): value is number => value !== null);

  switch (ref.aggregation) {
    case 'greatest':
      return values.length > 0 ? Math.max(...values) : null;
    case 'total':
      return values.reduce((sum, value) => sum + value, 0);
    case 'least':
      return values.length > 0 ? Math.min(...values) : null;
    case 'value':
      return values[0] ?? null;
    default:
      return null;
  }
}

function readTrait(snap: RuntimeObjectSnapshot, trait: ThisWayTrait): number | null {
  switch (trait) {
    case 'object':
      return 1;
    case 'power':
      return snap.power;
    case 'toughness':
      return snap.toughness;
    case 'manaValue':
      return snap.manaValue;
    case 'colorCount':
      return snap.colors.length;
    case 'isCreature':
      return snap.types.includes('creature') ? 1 : 0;
    case 'isLand':
      return snap.types.includes('land') ? 1 : 0;
    case 'isNonland':
      return snap.types.includes('land') ? 0 : 1;
    default:
      return null;
  }
}

export function resolveGreatestPowerExiledThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number | null {
  return resolveThisWayTrait({
    binding: 'this_way',
    antecedentStepIndex,
    trait: 'power',
    aggregation: 'greatest',
    subjectFilter: { typeLineMatch: { includes: ['creature'] } },
  }, ctx);
}

export function resolveGreatestManaValueExiledThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number | null {
  return resolveThisWayTrait({
    binding: 'this_way',
    antecedentStepIndex,
    trait: 'manaValue',
    aggregation: 'greatest',
  }, ctx);
}

export function resolveCountExiledThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number | null {
  return resolveThisWayTrait({
    binding: 'this_way',
    antecedentStepIndex,
    trait: 'isNonland',
    aggregation: 'count',
  }, ctx);
}

export function resolveTotalPowerExiledThisWay(
  ctx: OracleIRExecutionContext,
  antecedentStepIndex: number,
): number | null {
  return resolveThisWayTrait({
    binding: 'this_way',
    antecedentStepIndex,
    trait: 'power',
    aggregation: 'total',
    subjectFilter: { typeLineMatch: { includes: ['creature'] } },
  }, ctx);
}
