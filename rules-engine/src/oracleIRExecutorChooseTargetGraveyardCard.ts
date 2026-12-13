import type { GameState } from '../../shared/src';

/**
 * "choose target creature card in your graveyard" binds a card already chosen for the trigger
 * (GRAVEYARD_SELECTION) rather than a battlefield creature. Returns null when the wording is not a
 * graveyard-card choice; otherwise the bound ids that are legal cards for it.
 */
function isPermanentCardType(typeLine: string): boolean {
  return ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'].some((type) => typeLine.includes(type));
}

function graveyardOf(state: any, playerId: string, zone: 'graveyard' | 'exile' = 'graveyard'): any[] {
  const player = ((state?.players || []) as any[]).find((entry) => String(entry?.id || '') === playerId);
  const fromPlayer = Array.isArray(player?.[zone]) ? player[zone] : [];
  const fromZones = Array.isArray(state?.zones?.[playerId]?.[zone]) ? state.zones[playerId][zone] : [];
  if (fromPlayer.length === 0) return fromZones;
  if (fromZones.length === 0) return fromPlayer;
  const seen = new Set(fromPlayer.map((card: any) => String(card?.id || '').trim()));
  return [...fromPlayer, ...fromZones.filter((card: any) => !seen.has(String(card?.id || '').trim()))];
}

function playerIds(state: any): string[] {
  const ids = [
    ...((state?.players || []) as any[]).map((player) => String(player?.id || '').trim()),
    ...Object.keys(state?.zones || {}),
  ].filter(Boolean);
  return [...new Set(ids)];
}

function cardMatchesRequiredType(typeLine: string, requiredType: string): boolean {
  if (!requiredType) return true;
  // "permanent card" is any permanent type. The word permanent is not printed on the type line.
  if (requiredType === 'permanent') return isPermanentCardType(typeLine);
  return typeLine.includes(requiredType);
}

export function pickBoundGraveyardCardTargetIds(
  state: GameState,
  targetText: string,
  controllerId: string,
  boundIds: readonly string[],
): string[] | null {
  const text = String(targetText || '').toLowerCase();
  // "choose target face-up exiled card" (Riftsweeper) / "target card in exile": the same binding over exile.
  const zone: 'graveyard' | 'exile' = /\bexiled cards?\b|\bcards?\b[^.]*\b(?:in|from) exile\b/.test(text) ? 'exile' : 'graveyard';
  if (zone === 'graveyard' && !/\bcards?\b[^.]*\bgraveyards?\b/.test(text)) return null;
  const yoursOnly = zone === 'graveyard' && /\byour graveyard\b/.test(text);
  const typeMatch = text.match(/\btarget\s+([a-z]+)\s+cards?\b/);
  const requiredType = typeMatch && typeMatch[1] !== 'a' ? typeMatch[1] : '';
  const owners = yoursOnly && controllerId ? [controllerId] : playerIds(state);
  const legal: string[] = [];
  for (const id of boundIds) {
    for (const ownerId of owners) {
      const card = graveyardOf(state, ownerId, zone).find((entry: any) => String(entry?.id || '').trim() === id);
      if (!card) continue;
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      if (!cardMatchesRequiredType(typeLine, requiredType)) continue;
      legal.push(id);
      break;
    }
  }
  return legal;
}
