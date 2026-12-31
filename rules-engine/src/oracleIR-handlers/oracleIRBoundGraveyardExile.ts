import { readPlayerZoneCards, writePlayerZoneCards } from '../oracleIRExecutorPlayerZoneAccess';

export function tryApplyBoundGraveyardExile(state: any, step: any): any | null {
  if (!Array.isArray(step?.boundGraveyardExileTargetIds)) return null;
  const ids: string[] = step.boundGraveyardExileTargetIds;
  const player = (state.players || []).find((p: any) => ids.includes(String(p?.id)));
  if (!player) {
    return {
      applied: false,
      message: 'Skipped move zone (unsupported selector): ' + step.raw,
      reason: 'unsupported_object_selector',
    };
  }
  const pid = player.id;
  const cards = readPlayerZoneCards(state, pid, player, 'graveyard');
  if (cards.length === 0) {
    return { applied: true, state, log: ['No cards to exile from the target graveyard'], lastMovedCards: [], lastExiledCards: [], lastExiledCardCount: 0 };
  }
  const nextPlayer = { ...player };
  const existingZones = state.zones || {};
  const next: any = {
    ...state,
    players: state.players.map((p: any) => p === player ? nextPlayer : p),
    zones: { ...existingZones, [pid]: { ...(existingZones[pid] || {}) } },
  };
  const exile = readPlayerZoneCards(state, pid, player, 'exile');
  writePlayerZoneCards(next, pid, nextPlayer, 'graveyard', []);
  writePlayerZoneCards(next, pid, nextPlayer, 'exile', [...exile, ...cards.map((c: any) => ({ ...c, zone: 'exile' }))]);
  return {
    applied: true,
    state: next,
    log: ['Exiled ' + cards.length + ' card(s) from ' + pid + "'s graveyard"],
    lastMovedCards: cards,
    lastExiledCards: cards,
    lastExiledCardCount: cards.length,
  };
}
