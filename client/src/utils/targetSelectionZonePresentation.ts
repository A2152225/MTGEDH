// AM-33: TARGET_SELECTION presentation for cards in exile (and other card zones) and player targets.
// Server shapes (read-only references):
//  - triggeredAbilityExiledCardTargets.ts (Riftsweeper): { id, label, description: type_line, imageUrl, zoneOwnerId, zone: 'exile' }
//  - oracleIrServerGenericPlayerChoicePrompts.ts (Koh, Dauthi Voidwalker): { id, name, type: 'card', zone: 'exile' } (no image)
//  - player targets usually carry type/description 'player' and a name, but fall back to the raw id when unnamed.

import { lookupStackZoneTarget } from './stackZoneTargetLookup';

const CARD_ZONES = new Set(['exile', 'graveyard', 'hand', 'library']);

export const TARGET_ZONE_BADGE_LABELS: Record<string, string> = {
  exile: 'Exile',
  graveyard: 'Graveyard',
  hand: 'Hand',
  library: 'Library',
};

/** Badge text for a card-zone target ("Exile"), or null for battlefield permanents, players and stack items. */
export function targetZoneBadgeLabel(target: { type?: string; zone?: string } | null | undefined): string | null {
  if (!target || target.type === 'player' || target.type === 'stack') return null;
  const zone = String(target.zone || '').toLowerCase();
  return TARGET_ZONE_BADGE_LABELS[zone] || null;
}

function imageOfCard(card: any): string | undefined {
  const inner = card?.card && typeof card.card === 'object' ? card.card : undefined;
  const faces = card?.card_faces || inner?.card_faces;
  const face = Array.isArray(faces) ? faces.find((f: any) => f?.image_uris?.small || f?.image_uris?.normal)?.image_uris : undefined;
  const url = card?.imageUrl || card?.image_uris?.small || card?.image_uris?.normal || inner?.image_uris?.small
    || inner?.image_uris?.normal || face?.small || face?.normal;
  return url ? String(url) : undefined;
}

function isFaceDown(card: any): boolean {
  return card?.faceDown === true || card?.isFaceDown === true;
}

/**
 * Normalizes one mapped TARGET_SELECTION option:
 *  - card-zone targets (zone exile/graveyard/...) become type 'card' so they group as "Cards in exile";
 *  - zoneOwnerId becomes the owner (with the player's name);
 *  - missing images/cards are filled from the viewer's zones (never for face-down cards);
 *  - player targets whose name is missing or equals the raw id use the player's name.
 */
export function normalizeZoneAndPlayerTargetOption<T extends Record<string, any>>(
  raw: any,
  mapped: T,
  view: any,
  playerNames: Record<string, string> | undefined,
): T {
  const names = playerNames || {};
  const next: Record<string, any> = { ...mapped };
  const id = String(next.id || '');

  if (next.type === 'player') {
    const known = names[id];
    if (known && (!next.name || next.name === id || next.name === 'Unknown')) next.name = known;
    if (known && next.displayName === id) next.displayName = known;
    return next as T;
  }

  const zone = String(raw?.zone || next.zone || '').toLowerCase();
  const rawType = String(raw?.type || '').toLowerCase();
  const isCardZone = CARD_ZONES.has(zone);
  if (isCardZone && next.type !== 'stack') next.type = 'card';
  if (!isCardZone && (rawType === 'graveyard_card' || rawType === 'exile_card')) next.type = 'card';

  const zoneOwner = String(raw?.zoneOwnerId || '').trim();
  if (zoneOwner) {
    if (!next.owner) next.owner = zoneOwner;
    if (!next.ownerName || next.ownerName === next.owner) next.ownerName = names[zoneOwner] || next.ownerName || zoneOwner;
  }

  if ((zone === 'exile' || zone === 'graveyard' || rawType === 'graveyard_card' || rawType === 'exile_card') && id) {
    const hit = lookupStackZoneTarget({ targetId: id, players: view?.players, zones: view?.zones, stack: view?.stack });
    if (hit?.card && !isFaceDown(hit.card)) {
      if (!next.card) next.card = hit.card;
      if (!next.imageUrl) {
        const img = imageOfCard(hit.card);
        if (img) next.imageUrl = img;
      }
      if (!next.typeLine) {
        const tl = hit.card?.type_line || hit.card?.card?.type_line;
        if (tl) next.typeLine = String(tl);
      }
      if (hit.ownerId && !next.owner) {
        next.owner = hit.ownerId;
        if (!next.ownerName) next.ownerName = names[hit.ownerId] || hit.ownerId;
      }
      if (hit.name && (!next.name || next.name === 'Unknown' || next.name === id)) next.name = hit.name;
      if (!next.zone) next.zone = hit.zone;
      if (next.type !== 'stack') next.type = 'card';
    }
  }
  return next as T;
}
