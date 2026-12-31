import type { GameContext } from '../context.js';

const ZONES = ['hand', 'graveyard', 'exile', 'library', 'commandZone'] as const;

/**
 * A deferred spell finishes resolving after the IR choice handler has already applied
 * its effect. The following IR zone sync copies player mirrors over state.zones, so the
 * card moved by finalization must also be present in the owner's player mirror.
 */
export function mirrorDeferredResolvedSpellToPlayerZones(ctx: GameContext, card: any): void {
  const state = (ctx as any)?.state;
  const cardId = String(card?.id || '').trim();
  if (!state || !cardId) return;
  if ((state.stack || []).some((item: any) => String(item?.card?.id || '') === cardId)) return;

  const same = (entry: any) => String(entry?.id || '').trim() === cardId;
  for (const player of (state.players || []) as any[]) {
    const playerId = String(player?.id || '').trim();
    const zones = state.zones?.[playerId];
    if (!playerId || !zones) continue;
    for (const zone of ZONES) {
      const current = zones[zone];
      if (!Array.isArray(current)) continue;
      const index = current.findIndex(same);
      if (index < 0) continue;
      const mirror = zone === 'library'
        ? ((ctx as any).libraries instanceof Map ? (ctx as any).libraries.get(playerId) : undefined)
        : player[zone];

      if (Array.isArray(player[zone]) && !player[zone].some(same)) {
        const next = [...player[zone]];
        next.splice(Math.min(index, next.length), 0, current[index]);
        player[zone] = next;
      }
      if (zone === 'library' && Array.isArray(mirror) && !mirror.some(same)) {
        const next = [...mirror];
        next.splice(Math.min(index, next.length), 0, current[index]);
        (ctx as any).libraries.set(playerId, next);
      }

      for (const other of ZONES) {
        if (other === zone || !Array.isArray(player[other])) continue;
        if (Array.isArray(zones[other]) && zones[other].some(same)) continue;
        if (player[other].some(same)) player[other] = player[other].filter((entry: any) => !same(entry));
      }
      if (zone !== 'library' && (ctx as any).libraries instanceof Map) {
        const library = (ctx as any).libraries.get(playerId);
        if (Array.isArray(library) && library.some(same) && !(Array.isArray(zones.library) && zones.library.some(same))) {
          (ctx as any).libraries.set(playerId, library.filter((entry: any) => !same(entry)));
        }
      }
    }
  }
}
