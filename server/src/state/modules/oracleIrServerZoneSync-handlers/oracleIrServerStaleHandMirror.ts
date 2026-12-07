// state.players[].hand is a mirror the Oracle IR run leaves behind; state.zones[pid].hand is the
// server's own record. When a later non-IR move (a discard prompt answered) empties the zone hand,
// the mirror still lists the moved cards. An empty zone hand is then authoritative: every mirrored
// card already sits in another of that player's zones. A fixture that only fills players[].hand
// (cards in no other zone) keeps its mirror.
// Public entry: isStaleEmptiedHandMirror.

function cardIds(cards: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(cards)) return ids;
  for (const card of cards) {
    const id = String((card as any)?.id || '').trim();
    if (id) ids.add(id);
  }
  return ids;
}

export function isStaleEmptiedHandMirror(playerZones: any, mirrorHand: unknown, libraryCards?: unknown): boolean {
  if (!playerZones || !Array.isArray(playerZones.hand) || playerZones.hand.length > 0) return false;
  if (Number(playerZones.handCount) !== 0) return false;
  if (!Array.isArray(mirrorHand) || mirrorHand.length === 0) return false;
  const elsewhere = new Set<string>([
    ...cardIds(playerZones.graveyard),
    ...cardIds(playerZones.exile),
    ...cardIds(playerZones.library),
    ...cardIds(libraryCards),
  ]);
  return mirrorHand.every((card) => {
    const id = String((card as any)?.id || '').trim();
    return Boolean(id) && elsewhere.has(id);
  });
}
