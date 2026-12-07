// Counts for "for each <object> <verb> this way" riders whose antecedent step acted on a variable set
// of objects in the same resolution: "for each permanent sacrificed this way" (Reprocess), "for each card
// returned to your hand this way" (Paradoxical Outcome), "for each Gate tapped this way" (Guild Summit).
// Also last-known counters of an object that left the battlefield earlier in the resolution ("the number
// of counters on that creature" after "Destroy target creature", Parting Thoughts).
//
// Public entries: evaluateActedThisWayCount, readLastKnownCountersFromLedger, permanentsReturnedToHand,
// permanentsThatLeftBattlefield, LEFT_BATTLEFIELD_PERMANENTS_CTX_KEY, countLedgerExiledFromZone

import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  collectSacrificedPermanentsLedgerFirst,
  resolveAntecedentMovedCards,
} from './oracleIRLedgerCardAccess';

const OBJECT_WORDS = new Set(['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle']);

function idOf(obj: any): string {
  return String(obj?.objectId ?? obj?.id ?? obj?.card?.id ?? '').trim();
}

function dedupe(objects: readonly unknown[]): any[] {
  const seen = new Set<string>();
  const out: any[] = [];
  for (const obj of objects as any[]) {
    const id = idOf(obj);
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push(obj);
  }
  return out;
}

function typeLineOf(obj: any): string {
  return String(obj?.typeLine ?? obj?.type_line ?? obj?.card?.type_line ?? '').toLowerCase();
}

/** "permanent" / "card" match anything; a card type or subtype word ("Gate", "creature") must appear. */
function matchesHead(obj: any, head: string): boolean {
  const words = head.toLowerCase().split(/\s+/).filter(Boolean);
  const last = String(words[words.length - 1] || '').replace(/s$/, '');
  if (!last || last === 'permanent' || last === 'card' || last === 'object') return true;
  if (OBJECT_WORDS.has(last) || /^[a-z]+$/.test(last)) return new RegExp(`\\b${last}s?\\b`).test(typeLineOf(obj));
  return true;
}

function ownerOf(obj: any): string {
  return String(obj?.ownerId ?? obj?.owner ?? obj?.card?.owner ?? '').trim();
}

/** Returns null when the phrase is not an "acted this way" count (other evaluators continue). */
export function evaluateActedThisWayCount(
  controllerId: string,
  expr: string,
  ctx: OracleIRExecutionContext,
  state?: { readonly battlefield?: readonly unknown[] },
): number | null {
  const sacrificed = expr.match(/^(.+?) sacrificed this way$/);
  if (sacrificed) {
    return dedupe(collectSacrificedPermanentsLedgerFirst(ctx)).filter((obj) => matchesHead(obj, sacrificed[1])).length;
  }
  const returned = expr.match(/^(.+?) returned to (your|their|its owner's|their owners'|owners') hands? this way$/);
  if (returned) {
    const moved = dedupe(resolveAntecedentMovedCards(ctx)).filter((obj) => matchesHead(obj, returned[1]));
    return returned[2] === 'your'
      ? moved.filter((obj) => !ownerOf(obj) || ownerOf(obj) === controllerId).length
      : moved.length;
  }
  const tapped = expr.match(/^(.+?) tapped this way$/);
  if (tapped) {
    const count = Number((ctx as any).lastTappedMatchingPermanentCount);
    if (Number.isFinite(count)) return Math.max(0, count);
    // Resumed after a tap prompt: the steps after the choice run separately, with the chosen ids
    // (already tapped by the prompt) instead of the count.
    const chosen = Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext!.chosenObjectIds : [];
    if (!state || chosen.length === 0) return null;
    const chosenIds = new Set(chosen.map((id) => String(id || '').trim()).filter(Boolean));
    const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
    return battlefield.filter((perm: any) =>
      chosenIds.has(String(perm?.id || '').trim()) && Boolean(perm?.tapped) && matchesHead(perm, tapped[1])).length;
  }
  return null;
}

/**
 * Permanents a move-to-hand step took off the battlefield, as moved-card snapshots, for handlers that
 * report only a log (so "for each card returned to your hand this way" can count them).
 */
export function permanentsReturnedToHand(before: readonly unknown[] | undefined, after: readonly unknown[] | undefined): any[] {
  return permanentsThatLeftBattlefield(before, after)
    .filter((perm: any) => !perm?.isToken)
    .map((perm: any) => ({
      ...(perm?.card || {}),
      id: String(perm?.card?.id || perm?.id || ''),
      permanentId: String(perm?.id || ''),
      owner: perm?.owner,
      controller: perm?.controller,
      type_line: perm?.card?.type_line,
      zone: 'hand',
    }));
}

/** Context key: battlefield permanents (as they last existed) that the previous destroy step removed. */
export const LEFT_BATTLEFIELD_PERMANENTS_CTX_KEY = 'lastLeftBattlefieldPermanents';

/** Battlefield permanents present before a step and gone after it, with their last-known state. */
export function permanentsThatLeftBattlefield(before: readonly unknown[] | undefined, after: readonly unknown[] | undefined): any[] {
  const afterIds = new Set((Array.isArray(after) ? after : []).map((perm: any) => String(perm?.id || '').trim()));
  return (Array.isArray(before) ? before : []).filter((perm: any) => {
    const id = String(perm?.id || '').trim();
    return Boolean(id) && !afterIds.has(id);
  });
}

/**
 * Cards an earlier exile step of this resolution took from `zone` (owned by `ownerId`), read from the
 * step ledger. On the server path a bridged zone step records its objects in the ledger and drops the
 * lastExiledCards carry-over, so "draws a card for each card exiled from their hand this way" (The End)
 * reads them here. Returns null when no exile step has ledger snapshots.
 */
export function countLedgerExiledFromZone(
  ctx: OracleIRExecutionContext | undefined,
  zone: string,
  ownerId: string,
): number | null {
  const ledger = ctx?.stepLedger;
  const kinds = ctx?.appliedStepKinds;
  if (!ledger || !kinds) return null;
  let sawExileStep = false;
  const ids = new Set<string>();
  for (const [index, snapshots] of ledger) {
    if (!/exile/.test(String(kinds.get(Number(index)) || ''))) continue;
    sawExileStep = true;
    for (const snap of snapshots || []) {
      if (String(snap?.zone || '') !== zone) continue;
      if (String(snap?.ownerId || '') !== ownerId) continue;
      ids.add(String(snap?.objectId || snap?.transitionId || ids.size));
    }
  }
  return sawExileStep ? ids.size : null;
}

/** Counters an object had when an earlier step of this resolution moved it (CR 608.2h last-known info). */
export function readLastKnownCountersFromLedger(
  ctx: OracleIRExecutionContext | undefined,
  objectId: string,
): Readonly<Record<string, number>> | null {
  const id = String(objectId || '').trim();
  if (!id) return null;
  const sameObject = (obj: any) => [obj?.objectId, obj?.permanentId, obj?.id, obj?.cardInstanceId]
    .some((value) => String(value || '').trim() === id);
  for (const snapshots of ctx?.stepLedger?.values() ?? []) {
    for (const snap of snapshots || []) {
      if (sameObject(snap) && snap.counters && typeof snap.counters === 'object') return snap.counters;
    }
  }
  // Carry-over snapshots of the permanents the previous step moved.
  const leftBattlefield = (ctx as any)?.[LEFT_BATTLEFIELD_PERMANENTS_CTX_KEY];
  for (const moved of [
    ...(Array.isArray(leftBattlefield) ? leftBattlefield : []),
    ...(Array.isArray(ctx?.lastMovedCards) ? ctx!.lastMovedCards : []),
  ] as any[]) {
    if (sameObject(moved) && moved?.counters && typeof moved.counters === 'object') return moved.counters;
  }
  return null;
}
