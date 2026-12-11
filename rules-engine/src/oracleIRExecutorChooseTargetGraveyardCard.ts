import type { GameState } from '../../shared/src';

/**
 * "choose target creature card in your graveyard" binds a card already chosen for the trigger
 * (GRAVEYARD_SELECTION) rather than a battlefield creature. Returns null when the wording is not a
 * graveyard-card choice; otherwise the bound ids that are legal cards for it.
 */
function isPermanentCardType(typeLine: string): boolean {
  return ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'].some((type) => typeLine.includes(type));
}

function graveyardOf(state: any, playerId: string): any[] {
  const player = ((state?.players || []) as any[]).find((entry) => String(entry?.id || '') === playerId);
  const fromPlayer = Array.isArray(player?.graveyard) ? player.graveyard : [];
  const fromZones = Array.isArray(state?.zones?.[playerId]?.graveyard) ? state.zones[playerId].graveyard : [];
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
  if (!/\bcards?\b[^.]*\bgraveyards?\b/.test(text)) return null;
  const yoursOnly = /\byour graveyard\b/.test(text);
  const typeMatch = text.match(/\btarget\s+([a-z]+)\s+cards?\b/);
  const requiredType = typeMatch && typeMatch[1] !== 'a' ? typeMatch[1] : '';
  const owners = yoursOnly && controllerId ? [controllerId] : playerIds(state);
  const legal: string[] = [];
  for (const id of boundIds) {
    for (const ownerId of owners) {
      const card = graveyardOf(state, ownerId).find((entry: any) => String(entry?.id || '').trim() === id);
      if (!card) continue;
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      if (!cardMatchesRequiredType(typeLine, requiredType)) continue;
      legal.push(id);
      break;
    }
  }
  return legal;
}
