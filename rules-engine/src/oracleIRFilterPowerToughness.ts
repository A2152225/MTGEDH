// Effective power/toughness for comparison filters ("creatures with power 4 or greater", "for each
// creature you control with toughness ...", "the creature with the least power").
// Many of those filters only receive a permanent. While Oracle IR steps execute, the running loop's
// game state is kept here so they read the same current P/T as the battlefield badge: counters,
// anthems, equipment, pumps and set-base effects. Filters that say "base power" must not use this.
// Without a live resolver (stand-alone rules-engine use) or for objects off the battlefield the
// readers answer null and callers keep their previous value.
// Public: enterFilterStatScope, leaveFilterStatScope, bindFilterStatScope, readFilterStat,
// readFilterPower, readFilterToughness, filterStatState.
import { readCurrentPowerFromHook, readCurrentToughnessFromHook } from './currentPowerToughnessHook';
import { reportHookFailure } from '../../shared/src/hookFailureReporter.js';

type Stat = 'power' | 'toughness';
type Frame = { readonly nextState: any; readonly currentCtx: any };
const frames: Frame[] = [];
let reading = false;

export function enterFilterStatScope(state: any, ctx: any): void {
  frames.push({ nextState: state, currentCtx: ctx });
}

export function leaveFilterStatScope(): void {
  frames.pop();
}

/** Follows the loop's live state, so counters and pumps from earlier steps count. */
export function bindFilterStatScope(loop: Frame): void {
  if (frames.length) frames[frames.length - 1] = loop;
}

function onBoard(state: any, perm: any): any | undefined {
  if (!perm || typeof perm !== 'object' || !Array.isArray(state?.battlefield)) return undefined;
  const id = String(perm.id ?? '').trim();
  if (!id) return undefined;
  const found = state.battlefield.find((entry: any) => entry === perm || String(entry?.id ?? '').trim() === id);
  if (!found) return undefined;
  if (found === perm) return found;
  // A processed copy of the permanent is fine; a card in another zone that shares the id is not.
  if (!perm.card || !(perm.controller || perm.controllerId)) return undefined;
  if (perm.zone && perm.zone !== 'battlefield') return undefined;
  return found;
}

/** The full game state for a permanent when the caller only has a partial one. */
export function filterStatState(perm: any, fallback?: any): any {
  const state = frames[frames.length - 1]?.nextState;
  return state && onBoard(state, perm) ? state : fallback;
}

export function readFilterStat(perm: any, stat: Stat, state?: any): number | null {
  if (reading) return null;
  const frame = frames[frames.length - 1];
  const use = state && Array.isArray(state.battlefield) ? state : frame?.nextState;
  const found = onBoard(use, perm);
  if (!found) return null;
  const hasStat = [found.basePower, found.baseToughness, found.effectivePower, found.power, found.toughness, found.card?.power, found.card?.toughness]
    .some((v) => v !== undefined && v !== null && v !== '');
  if (!hasStat && !/\bcreature\b/i.test(String(found.card?.type_line || found.type_line || ''))) return null;
  reading = true;
  try {
    const resolver = frame?.currentCtx?.resolveCurrentPowerToughness;
    if (typeof resolver === 'function') {
      const value = Number(resolver(use, found)?.[stat]);
      if (Number.isFinite(value)) return value;
    }
    return stat === 'power' ? readCurrentPowerFromHook(use, found) : readCurrentToughnessFromHook(use, found);
  } catch (err) {
    reportHookFailure('currentPowerToughnessHook.filter', err, { source: 'oracleIRFilterPowerToughness' });
    return null;
  } finally {
    reading = false;
  }
}

export function readFilterPower(perm: any, state?: any): number | null {
  return readFilterStat(perm, 'power', state);
}

export function readFilterToughness(perm: any, state?: any): number | null {
  return readFilterStat(perm, 'toughness', state);
}
