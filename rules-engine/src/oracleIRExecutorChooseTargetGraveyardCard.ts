import type { GameState } from '../../shared/src';

/**
 * "choose target creature card in your graveyard" binds a card already chosen for the trigger
 * (GRAVEYARD_SELECTION) rather than a battlefield creature. Returns null when the wording is not a
 * graveyard-card choice; otherwise the bound ids that are legal cards for it.
 */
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
  const legal: string[] = [];
  for (const id of boundIds) {
    for (const player of ((state as any).players || []) as any[]) {
      if (yoursOnly && String(player?.id || '') !== controllerId) continue;
      const card = ((player?.graveyard || []) as any[]).find((c: any) => String(c?.id || '').trim() === id);
      if (!card) continue;
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      if (requiredType && !typeLine.includes(requiredType)) continue;
      legal.push(id);
      break;
    }
  }
  return legal;
}
