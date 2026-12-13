/**
 * state/modules/activationCostRefund.ts
 *
 * CR 602.2 / 728.1: an activation that can't be finished is rewound, so every cost already paid comes back. The
 * exile-from-graveyard cost path (Coin of Fate, Zombie Assassin, Corpseweft) exiles the chosen cards first, then pays
 * mana, life and {T}, then the source-only parts (sacrifice/exile it, remove counters from it), possibly after a target
 * prompt. When a later part fails or the target prompt is cancelled, this puts everything back.
 *
 * The record holds absolute values captured before the mana/life/tap were paid, so applying it gives the same state
 * live and in replay (playerInitiatedStepCancel.activationCostRefund). Cards are only moved back when they are still
 * in exile, so applying it twice changes nothing.
 * Public entry symbols: ActivationCostRefundRecord, captureActivationCostRefund, applyActivationCostRefund.
 */

export type ActivationCostRefundRecord = {
  playerId: string;
  permanentId: string;
  pool: Record<string, number>;
  life?: number;
  energy?: number;
  sourceTapped?: boolean;
  sourceCounters?: Record<string, number>;
  exiledFromGraveyard?: string[];
};

function numericEntries(source: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries((source && typeof source === 'object' ? source : {}) as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

/** What the activation still has to pay is captured now; exiledFromGraveyard lists the cards already exiled for it. */
export function captureActivationCostRefund(state: any, playerId: string, permanentId: string, exiledFromGraveyard: unknown): ActivationCostRefundRecord {
  const source = (Array.isArray(state?.battlefield) ? state.battlefield : []).find((perm: any) => perm && String(perm.id) === String(permanentId));
  const life = Number(state?.life?.[playerId]);
  const energy = state?.energy?.[playerId];
  return {
    playerId: String(playerId),
    permanentId: String(permanentId),
    pool: numericEntries((state?.manaPool || {})[playerId]),
    ...(Number.isFinite(life) ? { life } : {}),
    ...(typeof energy === 'number' ? { energy } : {}),
    ...(source ? { sourceTapped: Boolean(source.tapped), sourceCounters: numericEntries(source.counters) } : {}),
    exiledFromGraveyard: (Array.isArray(exiledFromGraveyard) ? exiledFromGraveyard : []).map((id: any) => String(id)).filter(Boolean),
  };
}

function returnExiledCardToGraveyard(state: any, cardId: string, fallbackOwner: string): boolean {
  const zones = state?.zones || {};
  for (const [zonePlayerId, playerZones] of Object.entries(zones) as Array<[string, any]>) {
    const exile: any[] = Array.isArray(playerZones?.exile) ? playerZones.exile : [];
    const index = exile.findIndex((card: any) => card && String(card.id) === cardId);
    if (index < 0) continue;
    const [card] = exile.splice(index, 1);
    if (typeof playerZones.exileCount === 'number') playerZones.exileCount = exile.length;
    const ownerId = String(card?.owner || zonePlayerId || fallbackOwner);
    const ownerZones = zones[ownerId] || playerZones;
    ownerZones.graveyard = Array.isArray(ownerZones.graveyard) ? ownerZones.graveyard : [];
    const restored = { ...card, zone: 'graveyard' };
    delete restored.exiledWithSourceId;
    delete restored.exiledBy;
    ownerZones.graveyard.push(restored);
    ownerZones.graveyardCount = ownerZones.graveyard.length;
    return true;
  }
  return false;
}

/** Puts the paid costs back; returns true when anything changed. */
export function applyActivationCostRefund(state: any, record: ActivationCostRefundRecord | null | undefined): boolean {
  if (!state || !record || typeof record !== 'object') return false;
  const playerId = String(record.playerId || '');
  if (!playerId) return false;
  let changed = false;

  for (const cardId of Array.isArray(record.exiledFromGraveyard) ? record.exiledFromGraveyard : []) {
    if (returnExiledCardToGraveyard(state, String(cardId), playerId)) changed = true;
  }

  state.manaPool = state.manaPool || {};
  const pool = state.manaPool[playerId] = state.manaPool[playerId] || {};
  for (const key of new Set([...Object.keys(record.pool || {}), ...Object.keys(numericEntries(pool))])) {
    const had = Number((record.pool || {})[key] || 0);
    if (Number(pool[key] || 0) !== had) { pool[key] = had; changed = true; }
  }

  if (typeof record.life === 'number' && state.life && Number(state.life[playerId]) !== record.life) {
    state.life[playerId] = record.life;
    const player = (state.players || []).find((p: any) => p && String(p.id) === playerId);
    if (player && typeof player.life === 'number') player.life = record.life;
    changed = true;
  }

  if (typeof record.energy === 'number' && state.energy && Number(state.energy[playerId]) !== record.energy) {
    state.energy[playerId] = record.energy;
    if (state.energyCount && typeof state.energyCount === 'object') state.energyCount[playerId] = record.energy;
    changed = true;
  }

  const source = (Array.isArray(state.battlefield) ? state.battlefield : []).find((perm: any) => perm && String(perm.id) === String(record.permanentId));
  if (source) {
    if (typeof record.sourceTapped === 'boolean' && Boolean(source.tapped) !== record.sourceTapped) { source.tapped = record.sourceTapped; changed = true; }
    if (record.sourceCounters) {
      const now = numericEntries(source.counters);
      for (const key of new Set([...Object.keys(record.sourceCounters), ...Object.keys(now)])) {
        const had = Number(record.sourceCounters[key] || 0);
        if (Number(now[key] || 0) === had) continue;
        source.counters = { ...(source.counters || {}) };
        if (had > 0) source.counters[key] = had; else delete source.counters[key];
        changed = true;
      }
    }
  }
  return changed;
}
