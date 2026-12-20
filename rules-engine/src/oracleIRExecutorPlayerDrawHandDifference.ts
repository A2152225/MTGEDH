/**
 * Origin parent: rules-engine/src/oracleIRExecutorPlayerStepShared.ts
 * Cluster: Tales of the Ancestors draw amount — difference between a player's
 *   hand size and the player with the most cards in hand.
 * Public: resolveHandDifferenceDrawAmount
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleQuantity } from './oracleIR';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

function handSize(state: GameState, playerId: PlayerID): number {
  const player = (state.players || []).find((entry) => String(entry?.id || '') === String(playerId));
  return readPlayerZoneCards(state, playerId, player, 'hand').length;
}

export function resolveHandDifferenceDrawAmount(
  state: GameState,
  amount: OracleQuantity,
  playerId: PlayerID | undefined,
): number | null {
  if (!playerId || amount?.kind !== 'reference_amount') return null;
  const raw = String(amount.raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!/difference between their hand size and the player with the most cards in hand/.test(raw)
    && !/draws cards equal to the difference/.test(raw)) {
    return null;
  }
  const sizes = (state.players || []).map((player) => handSize(state, player.id));
  const most = sizes.length > 0 ? Math.max(...sizes) : 0;
  return Math.max(0, most - handSize(state, playerId));
}
