/**
 * Casting a card from another player's graveyard ("cast target instant or
 * sorcery card from a graveyard" — Halo Forager). The card stays owned by its
 * owner (it leaves the owner's graveyard and, after resolution, goes to the
 * owner's graveyard or exile); the caster controls the spell.
 *
 * Live gate: the resolution prompt stamps a one-shot grant on the card
 * (castFromGraveyardGrantedTo = caster). castSpell itself accepts the card from
 * any graveyard so replay (events already validated live) stays deterministic.
 */

export const CAST_FROM_GRAVEYARD_GRANT_FIELD = 'castFromGraveyardGrantedTo';

function graveyardOf(state: any, ownerId: string): any[] | null {
  const zones = state?.zones?.[ownerId];
  return Array.isArray(zones?.graveyard) ? zones.graveyard : null;
}

/** Cards in OTHER players' graveyards that `playerId` was granted permission to cast. */
export function getGrantedOtherGraveyardCards(state: any, playerId: string): any[] {
  const zones = state?.zones && typeof state.zones === 'object' ? state.zones : {};
  const out: any[] = [];
  for (const ownerId of Object.keys(zones)) {
    if (ownerId === String(playerId)) continue;
    for (const card of graveyardOf(state, ownerId) || []) {
      if (card && String((card as any)[CAST_FROM_GRAVEYARD_GRANT_FIELD] || '') === String(playerId)) out.push(card);
    }
  }
  return out;
}

export function findCardGraveyardOwner(state: any, cardId: string): string | null {
  const zones = state?.zones && typeof state.zones === 'object' ? state.zones : {};
  for (const ownerId of Object.keys(zones)) {
    if ((graveyardOf(state, ownerId) || []).some((card: any) => String(card?.id || '') === String(cardId))) return ownerId;
  }
  return null;
}

/** Copy of `card` without the one-shot cast grant (the grant never survives a zone change). */
export function withoutCastFromGraveyardGrant(card: any): any {
  if (!card || typeof card !== 'object' || !(CAST_FROM_GRAVEYARD_GRANT_FIELD in card)) return card;
  const { [CAST_FROM_GRAVEYARD_GRANT_FIELD]: _grant, ...rest } = card;
  return rest;
}

export function grantCastFromGraveyard(card: any, playerId: string): void {
  if (card && typeof card === 'object') (card as any)[CAST_FROM_GRAVEYARD_GRANT_FIELD] = String(playerId);
}

export function clearCastFromGraveyardGrant(card: any): void {
  if (card && typeof card === 'object') delete (card as any)[CAST_FROM_GRAVEYARD_GRANT_FIELD];
}

/**
 * Remove `cardId` from a graveyard other than `casterId`'s. Returns the card
 * (owner stamped if missing) and its owner, or undefined.
 */
export function removeCardFromOtherPlayerGraveyard(
  state: any,
  casterId: string,
  cardId: string,
): { card: any; ownerId: string } | undefined {
  const zones = state?.zones && typeof state.zones === 'object' ? state.zones : {};
  for (const ownerId of Object.keys(zones)) {
    if (ownerId === String(casterId)) continue;
    const graveyard = graveyardOf(state, ownerId);
    if (!graveyard) continue;
    const index = graveyard.findIndex((card: any) => String(card?.id || '') === String(cardId));
    if (index < 0) continue;
    const [card] = graveyard.splice(index, 1);
    zones[ownerId].graveyardCount = graveyard.length;
    clearCastFromGraveyardGrant(card);
    if (card && !card.owner) card.owner = ownerId;
    const player = (state?.players || []).find((entry: any) => String(entry?.id || '') === ownerId);
    if (player && Array.isArray(player.graveyard)) {
      player.graveyard = player.graveyard.filter((entry: any) => String(entry?.id || '') !== String(cardId));
    }
    return { card, ownerId };
  }
  return undefined;
}
