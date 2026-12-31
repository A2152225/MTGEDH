// Activation cost payer for "Exile the top card of your library" (e.g. Storm Elemental).
export function payExileTopLibraryActivationCost(
  game: any,
  pid: string,
  manaCost: string | undefined,
  cardName: string,
  socket: any,
): { ok: true; exiledCard?: any } | { ok: false } {
  const costStr = String(manaCost || '');
  if (!/\bexile the top card of your library\b/i.test(costStr)) return { ok: true };
  const lib: any[] | undefined = game?.libraries?.get?.(pid) ?? game?.state?.zones?.[pid]?.library;
  if (!Array.isArray(lib) || lib.length === 0) {
    socket?.emit?.('error', {
      code: 'INSUFFICIENT_LIBRARY',
      message: `Cannot activate ${cardName}: your library has no cards to exile.`,
    });
    return { ok: false };
  }
  const topCard = lib.shift();
  const stateLib = game?.state?.zones?.[pid]?.library;
  if (Array.isArray(stateLib) && stateLib !== lib && stateLib[0]?.id === topCard?.id) {
    stateLib.shift();
  }
  const exiledCard = { ...topCard, zone: 'exile' };
  const zones = game?.state?.zones?.[pid];
  if (zones) {
    zones.exile = Array.isArray(zones.exile) ? zones.exile : [];
    zones.exile.push(exiledCard);
    zones.exileCount = zones.exile.length;
    zones.libraryCount = lib.length;
  }
  const player = (game?.state?.players || []).find((p: any) => String(p?.id || '') === String(pid));
  if (player) {
    player.exile = Array.isArray(player.exile) ? player.exile : [];
    if (!player.exile.some((c: any) => c?.id === exiledCard.id)) player.exile.push(exiledCard);
  }
  return { ok: true, exiledCard };
}
