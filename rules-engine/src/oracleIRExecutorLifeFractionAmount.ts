/**
 * Origin parent: oracleIRExecutorResolveQuantity.ts
 * Cluster moved: "half their life, rounded up/down".
 * Public: tryResolveHalfLifeAmount
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

function playerLife(state: GameState, playerId: string): number | null {
  const id = String(playerId || '').trim();
  if (!id) return null;
  const mapped = Number((state as { life?: Record<string, unknown> }).life?.[id]);
  if (Number.isFinite(mapped)) return mapped;
  const player = (state.players || []).find((entry: any) => String(entry?.id || '').trim() === id) as { life?: unknown } | undefined;
  const direct = Number(player?.life);
  return Number.isFinite(direct) ? direct : null;
}

export function tryResolveHalfLifeAmount(
  state: GameState,
  normalized: string,
  ctx: OracleIRExecutionContext,
): number | null {
  const match = normalized.match(/^half their life,?(?: rounded (up|down))?$/i);
  if (!match) return null;
  const playerId = String(
    ctx.selectorContext?.targetOpponentId
    || ctx.selectorContext?.targetPlayerId
    || (ctx as { targetOpponentId?: string }).targetOpponentId
    || (ctx as { targetPlayerId?: string }).targetPlayerId
    || '',
  ).trim() as PlayerID;
  const life = playerLife(state, playerId);
  if (life === null) return null;
  const half = life / 2;
  return Math.max(0, match[1] === 'down' ? Math.floor(half) : Math.ceil(half));
}
