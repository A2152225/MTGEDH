// "put it onto the battlefield from your graveyard" with no earlier antecedent names the source card
// itself (Yidaro, Wandering Monster), so the main move_zone body should resolve it.
// Public: isSourceCardReturnFromGraveyard.

export function isSourceCardReturnFromGraveyard(state: any, step: any, ctx: any, whatNorm: string, rawNorm: string): boolean {
  if (step?.to !== 'battlefield' || !/^it$/i.test(whatNorm) || !/\bfrom your graveyard\b/i.test(rawNorm)) return false;
  const controllerId = String(ctx?.controllerId || '').trim();
  const player = (Array.isArray(state?.players) ? state.players : []).find((p: any) => String(p?.id || '').trim() === controllerId);
  const graveyard: any[] = [
    ...(Array.isArray(player?.graveyard) ? player.graveyard : []),
    ...(Array.isArray(state?.zones?.[controllerId]?.graveyard) ? state.zones[controllerId].graveyard : []),
  ];
  const sourceId = String(ctx?.sourceId || '').trim();
  const sourceName = String(ctx?.sourceName || '').trim().toLowerCase();
  return graveyard.some((card: any) => (sourceId !== '' && String(card?.id || '').trim() === sourceId)
    || (sourceName !== '' && String(card?.name || card?.card?.name || '').trim().toLowerCase() === sourceName));
}
