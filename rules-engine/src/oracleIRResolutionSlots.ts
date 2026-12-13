/**
 * Object bindings for one Oracle IR resolution frame. Inputs are immutable JSON
 * so a pending prompt can keep its own version; snapshots stay in StepLedger.
 * Entry points: createResolutionInputs, bindResolutionObjects, requestObjectChoice,
 * answerObjectChoice, readResolutionInput and readStepSubjects.
 */
import type { PlayerID } from '../../shared/src';
import type { RuntimeObjectSnapshot, ThisWaySubjectFilter } from './oracleIRTransitionTypes';

interface SlotAddress {
  readonly stepIndex: number;
  readonly group: string;
}

export type ObjectChoiceAddress = SlotAddress & {
  readonly kind: 'choice';
  readonly playerId: PlayerID;
};

type BoundAddress = SlotAddress & { readonly kind: 'target' | 'cost' };
export type ResolutionInputAddress = BoundAddress | ObjectChoiceAddress;

type ObjectChoice = ObjectChoiceAddress & {
  readonly eligibleIds: readonly string[];
  readonly min: number;
  readonly max: number;
} & (
  | { readonly status: 'pending' }
  | { readonly status: 'answered'; readonly ids: readonly string[] }
);

type BoundObjects = BoundAddress & { readonly status: 'bound'; readonly ids: readonly string[] };

/** CR 601.2c-d. This list retains announcement order across controller groups,
 * including positions which are no longer legal at resolution. */
export interface AnnouncedTarget {
  readonly id: string;
  readonly group: string;
  readonly controllerId?: string;
  readonly zone?: 'battlefield' | 'player' | 'stack' | 'graveyard' | 'exile' | 'hand';
  readonly timestamp?: number;
  readonly share?: number;
}

export interface PaidAmounts {
  readonly x?: number;
  readonly mana?: number;
  readonly colors?: readonly string[];
  readonly removed?: readonly {
    readonly permanentId: string;
    readonly counterType: string;
    readonly count: number;
  }[];
}

export interface ResolutionInputs {
  /** Unique to this invocation, including its branch/copy, not the permanent ID. */
  readonly frameId: string;
  /** For a self-cast trigger, the distinct spell which supplied its paid inputs. */
  readonly castStackItemId?: string;
  readonly slots: readonly (BoundObjects | ObjectChoice)[];
  readonly targets?: readonly AnnouncedTarget[];
  readonly paid?: PaidAmounts;
}

export function createResolutionInputs(frameId: string): ResolutionInputs {
  if (!frameId.trim()) throw new Error('Missing resolution frame ID');
  return { frameId, slots: [] };
}

export function readResolutionInput(inputs: ResolutionInputs, address: ObjectChoiceAddress): ObjectChoice | undefined;
export function readResolutionInput(inputs: ResolutionInputs, address: BoundAddress): BoundObjects | undefined;
export function readResolutionInput(inputs: ResolutionInputs, address: ResolutionInputAddress) {
  return inputs.slots.find(slot =>
    slot.kind === address.kind && slot.stepIndex === address.stepIndex && slot.group === address.group &&
    (slot.kind !== 'choice' || (address.kind === 'choice' && slot.playerId === address.playerId)));
}

function checkAddress(address: ResolutionInputAddress): void {
  if (!Number.isSafeInteger(address.stepIndex) || address.stepIndex < 0 || !address.group.trim() ||
      (address.kind === 'choice' && !address.playerId.trim())) {
    throw new Error('Invalid resolution slot address');
  }
}

function checkIds(ids: readonly string[]): void {
  if (ids.some(id => !id.trim()) || new Set(ids).size !== ids.length) {
    throw new Error('Expected distinct nonempty object IDs within a slot');
  }
}

/** Already validated targets/paid objects. Never treat them as answers to later choices. */
export function bindResolutionObjects(
  inputs: ResolutionInputs, address: BoundAddress, ids: readonly string[],
): ResolutionInputs {
  checkAddress(address);
  checkIds(ids);
  if (readResolutionInput(inputs, address)) throw new Error('Object group already bound');
  const slot: BoundObjects = { ...address, status: 'bound', ids: [...ids] };
  return { ...inputs, slots: [...inputs.slots, slot] };
}

export function requestObjectChoice(
  inputs: ResolutionInputs, address: ObjectChoiceAddress, eligibleIds: readonly string[], min: number, max: number,
): ResolutionInputs {
  checkAddress(address);
  checkIds(eligibleIds);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || max < min || max > eligibleIds.length) {
    throw new Error('Invalid choice bounds');
  }
  if (readResolutionInput(inputs, address)) throw new Error('Choice already requested');
  const slot: ObjectChoice = { ...address, status: 'pending', eligibleIds: [...eligibleIds], min, max };
  return { ...inputs, slots: [...inputs.slots, slot] };
}

/** Caller supplies the authenticated chooser and rechecks live legality before commit. */
export function answerObjectChoice(
  inputs: ResolutionInputs, frameId: string, address: ObjectChoiceAddress, ids: readonly string[],
): ResolutionInputs {
  if (frameId !== inputs.frameId) throw new Error('Stale resolution frame');
  const slot = readResolutionInput(inputs, address);
  if (!slot) throw new Error('No choice requested for this player and group');
  checkIds(ids);
  if (slot.status === 'answered') {
    if (ids.length === slot.ids.length && ids.every((id, i) => slot.ids[i] === id)) return inputs;
    throw new Error('Choice already answered');
  }
  if (ids.length < slot.min || ids.length > slot.max || ids.some(id => !slot.eligibleIds.includes(id))) {
    throw new Error('Invalid choice selection');
  }
  const answered: ObjectChoice = { ...slot, status: 'answered', ids: [...ids] };
  return { ...inputs, slots: inputs.slots.map(item => item === slot ? answered : item) };
}

/** A snapshot can be an observation (e.g. scry), not proof of a committed move.
 * Undefined means no record. [] means a recorded group with no matching objects.
 */
export function readStepSubjects(
  ctx: { readonly stepLedger?: ReadonlyMap<number, readonly RuntimeObjectSnapshot[]> },
  stepIndex: number,
  filter?: ThisWaySubjectFilter,
): readonly RuntimeObjectSnapshot[] | undefined {
  const subjects = ctx.stepLedger?.get(stepIndex);
  if (!subjects || !filter) return subjects;
  return subjects.filter(snap => {
    if (filter.zone && snap.zone !== filter.zone) return false;
    if (filter.committedDestination && snap.committedDestination !== filter.committedDestination) return false;
    if (filter.ownerId !== undefined && snap.ownerId !== filter.ownerId) return false;
    if (filter.controllerId !== undefined && snap.controllerId !== filter.controllerId) return false;
    const typeLine = snap.typeLine.toLowerCase();
    for (const inc of filter.typeLineMatch?.includes ?? []) {
      if (!typeLine.includes(inc.toLowerCase())) return false;
    }
    for (const exc of filter.typeLineMatch?.excludes ?? []) {
      if (typeLine.includes(exc.toLowerCase())) return false;
    }
    return true;
  });
}
