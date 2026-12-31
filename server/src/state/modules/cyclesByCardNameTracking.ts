/**
 * state/modules/cyclesByCardNameTracking.ts
 *
 * Counts how often each player has cycled a card of each name this game (typecycling included,
 * CR 702.29f). Recorded when the cycling ability is activated, so "When you cycle this card"
 * triggers see the current cycle. The live path and the activateCycling replay both call it.
 *
 * Public entry symbol: recordCycleByCardName.
 */
export function recordCycleByCardName(state: any, playerId: unknown, cardName: unknown): void {
  const pid = String(playerId || '').trim();
  const name = String(cardName || '').trim().toLowerCase();
  if (!state || !pid || !name) return;
  const all = state.cyclesByCardName && typeof state.cyclesByCardName === 'object' ? state.cyclesByCardName : {};
  const mine = all[pid] && typeof all[pid] === 'object' ? all[pid] : {};
  state.cyclesByCardName = { ...all, [pid]: { ...mine, [name]: (Number(mine[name]) || 0) + 1 } };
}
