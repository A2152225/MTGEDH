/**
 * state/modules/spellCastAdditionalCostRollback.ts
 *
 * CR 601.2 / 728: a spell cast that is cancelled after its additional cost was paid is reversed.
 * The cost payment records what it did on the spell card (additionalCostRollback); cancelling the
 * mana payment undoes it: discarded cards go back to hand, life paid is restored, counters removed
 * for the cost go back (blight counters come off), creatures tapped for the cost untap, permanents
 * returned to hand for the cost (kicker "return a creature") go back onto the battlefield. Sacrifices are only applied when the
 * cast commits, so they need nothing. Used live (spellCastCancelRollback.ts) and by replay
 * (castSpellContinuation.additionalCostRollback), so both give the same state.
 * Public entry symbols: AdditionalCostRollbackRecord, recordAdditionalCostRollback, readAdditionalCostRollback,
 * applyAdditionalCostRollback, SPELL_CAST_TRANSIENT_CARD_KEYS.
 */

import { stampPermanentEntryTimestamp } from '../../../../rules-engine/src/permanentTimestamps.js';

export type AdditionalCostRollbackRecord = {
  costType?: string;
  /** Life total before the cost was paid. */
  lifeBefore?: number;
  discarded?: Array<{ cardId: string; zone: 'graveyard' | 'exile' }>;
  countersRemoved?: Array<{ permanentId: string; counterType: string; count: number }>;
  tapped?: string[];
  /** Counters the cost put on permanents (blight N). */
  countersPlaced?: Array<{ permanentId: string; counterType: string; count: number }>;
  /** Permanents returned to hand for the cost, as they were on the battlefield. */
  returned?: Array<{ permanent: any; ownerId: string }>;
};

/** Per-cast card flags that must not survive a cancelled (or finished) cast. */
export const SPELL_CAST_TRANSIENT_CARD_KEYS = [
  'additionalCostRollback',
  'pendingAdditionalCostSacrificeIds',
  'lockedSpellTargets',
  'additionalCostTax',
  'additionalCostOrPayChoice',
  'payLifeAdditionalCostResolved',
  'teamworkResolved',
  'teamworkWasPaid',
] as const;

/** Each paid additional cost replaces the record, so an older cast's record never lingers. */
/** Cards exiled from a graveyard to cast this spell, including power for "the exiled card's power". */
export function stampExiledCostCards(card: any, exiled: readonly any[]): void {
  if (!card || typeof card !== 'object') return;
  const snapshots = [];
  for (const entry of exiled) {
    const id = String(entry?.id || '').trim();
    if (!id) continue;
    const power = Number(entry?.power ?? entry?.card?.power);
    const manaValue = Number(entry?.cmc ?? entry?.manaValue ?? entry?.mana_value ?? entry?.card?.cmc);
    snapshots.push({
      id,
      name: String(entry?.name || entry?.card?.name || ''),
      ...(Number.isFinite(power) ? { power } : {}),
      ...(Number.isFinite(manaValue) ? { manaValue, cmc: manaValue } : {}),
      ...(entry?.type_line || entry?.card?.type_line
        ? { type_line: entry?.type_line || entry?.card?.type_line }
        : {}),
    });
  }
  if (snapshots.length > 0) card.exiledCostCards = snapshots;
}

/** Cards discarded to cast this spell, kept on the spell so its effect can read their mana value. */
export function stampDiscardedCostCards(card: any, discarded: readonly any[]): void {
  if (!card || typeof card !== 'object') return;
  const snapshots = [];
  for (const entry of discarded) {
    const id = String(entry?.id || '').trim();
    if (!id) continue;
    const manaValue = Number(entry?.cmc ?? entry?.manaValue ?? entry?.mana_value ?? entry?.card?.cmc);
    snapshots.push({
      id,
      name: String(entry?.name || entry?.card?.name || ''),
      ...(Number.isFinite(manaValue) ? { manaValue, cmc: manaValue } : {}),
      ...(entry?.type_line || entry?.card?.type_line
        ? { type_line: entry?.type_line || entry?.card?.type_line }
        : {}),
    });
  }
  if (snapshots.length > 0) card.discardedCostCards = snapshots;
}

export function recordAdditionalCostRollback(card: any, record: AdditionalCostRollbackRecord): void {
  if (!card || typeof card !== 'object') return;
  card.additionalCostRollback = JSON.parse(JSON.stringify(record));
}

export function readAdditionalCostRollback(card: any): AdditionalCostRollbackRecord | null {
  const record = card?.additionalCostRollback;
  return record && typeof record === 'object' && !Array.isArray(record) ? record as AdditionalCostRollbackRecord : null;
}

/** Undo a recorded additional-cost payment. Returns short descriptions of what was restored. */
export function applyAdditionalCostRollback(state: any, playerId: string, record: AdditionalCostRollbackRecord | null | undefined): string[] {
  const restored: string[] = [];
  if (!state || !playerId || !record || typeof record !== 'object') return restored;
  const zones = state.zones?.[playerId];

  for (const entry of Array.isArray(record.discarded) ? record.discarded : []) {
    const from = entry?.zone === 'exile' ? 'exile' : 'graveyard';
    const list: any[] | undefined = Array.isArray(zones?.[from]) ? zones[from] : undefined;
    if (!list || !Array.isArray(zones?.hand)) continue;
    const index = list.findIndex((card: any) => card && String(card.id) === String(entry.cardId));
    if (index < 0) continue;
    const [card] = list.splice(index, 1);
    zones.hand.push({ ...card, zone: 'hand' });
    restored.push(`${String(card?.name || 'card')} returned to hand`);
  }
  if (zones && Array.isArray(record.discarded) && record.discarded.length > 0) {
    zones.handCount = Array.isArray(zones.hand) ? zones.hand.length : zones.handCount;
    zones.graveyardCount = Array.isArray(zones.graveyard) ? zones.graveyard.length : zones.graveyardCount;
    zones.exileCount = Array.isArray(zones.exile) ? zones.exile.length : zones.exileCount;
  }

  const lifeBefore = Number(record.lifeBefore);
  if (Number.isFinite(lifeBefore)) {
    state.life = state.life || {};
    const current = Number(state.life[playerId]);
    if (current !== lifeBefore) {
      state.life[playerId] = lifeBefore;
      const player = (Array.isArray(state.players) ? state.players : []).find((p: any) => p && String(p.id) === String(playerId));
      if (player) player.life = lifeBefore;
      if (state.lifeLostThisTurn && Number.isFinite(current) && current < lifeBefore) {
        state.lifeLostThisTurn[playerId] = Math.max(0, Number(state.lifeLostThisTurn[playerId] || 0) - (lifeBefore - current));
      }
      restored.push(`life back to ${lifeBefore}`);
    }
  }

  const battlefield: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  for (const entry of Array.isArray(record.countersRemoved) ? record.countersRemoved : []) {
    const permanent = battlefield.find((p: any) => p && String(p.id) === String(entry?.permanentId));
    const count = Math.max(0, Math.floor(Number(entry?.count || 0)));
    if (!permanent || !entry?.counterType || count <= 0) continue;
    permanent.counters = permanent.counters || {};
    permanent.counters[entry.counterType] = Number(permanent.counters[entry.counterType] || 0) + count;
    restored.push(`${count} ${entry.counterType} counter${count === 1 ? '' : 's'} back on ${String(permanent.card?.name || 'permanent')}`);
  }
  for (const entry of Array.isArray(record.countersPlaced) ? record.countersPlaced : []) {
    const permanent = battlefield.find((p: any) => p && String(p.id) === String(entry?.permanentId));
    const count = Math.max(0, Math.floor(Number(entry?.count || 0)));
    const current = Number(permanent?.counters?.[entry?.counterType] || 0);
    if (!permanent || !entry?.counterType || count <= 0 || current < count) continue;
    if (current === count) delete permanent.counters[entry.counterType];
    else permanent.counters[entry.counterType] = current - count;
    restored.push(`${count} ${entry.counterType} counter${count === 1 ? '' : 's'} removed from ${String(permanent.card?.name || 'permanent')}`);
  }
  for (const entry of Array.isArray(record.returned) ? record.returned : []) {
    const snapshot = entry?.permanent;
    const permanentId = String(snapshot?.id || '');
    if (!permanentId || !Array.isArray(state.battlefield) || battlefield.some((p: any) => p && String(p.id) === permanentId)) continue;
    const ownerZones = state.zones?.[String(entry?.ownerId || snapshot?.owner || playerId)];
    const hand: any[] | undefined = Array.isArray(ownerZones?.hand) ? ownerZones.hand : undefined;
    const handIndex = hand ? hand.findIndex((card: any) => card && String(card.id) === String(snapshot?.card?.id || '')) : -1;
    if (handIndex < 0 && snapshot?.isToken !== true) continue;
    if (hand && handIndex >= 0) {
      hand.splice(handIndex, 1);
      ownerZones.handCount = hand.length;
    }
    const restoredPermanent = JSON.parse(JSON.stringify(snapshot));
    state.battlefield.push(restoredPermanent);
    // The snapshot keeps its old entry timestamp (the rollback undoes the move); one without it gets a fresh stamp (CR 613.7).
    stampPermanentEntryTimestamp(state, restoredPermanent);
    restored.push(`${String(snapshot?.card?.name || 'permanent')} back on the battlefield`);
  }
  for (const permanentId of Array.isArray(record.tapped) ? record.tapped : []) {
    const permanent = battlefield.find((p: any) => p && String(p.id) === String(permanentId));
    if (!permanent || !permanent.tapped) continue;
    permanent.tapped = false;
    restored.push(`${String(permanent.card?.name || 'permanent')} untapped`);
  }
  return restored;
}
