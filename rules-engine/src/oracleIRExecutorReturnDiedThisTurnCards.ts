/**
 * "Return to the battlefield all <type> cards in your graveyard that were put there from the battlefield
 * this turn" (Faith's Reward) for cards carrying the canonical server stamps putIntoGraveyardTurn and
 * putIntoGraveyardFrom. Uses the standard graveyard mover so the entry is recorded for replay.
 * Returns null when no canonically stamped card qualifies (the caller keeps its legacy-flag path).
 * Public: tryReturnStampedDiedThisTurnCards.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getCurrentTurnNumber } from './oracleIRExecutorPlayerZoneAccess';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOpsTargetedMovers';

function typeMatches(card: any, tokens: readonly string[]): boolean {
  const line = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  return tokens.some((tok) => tok === 'permanent'
    ? /\b(artifact|creature|enchantment|land|planeswalker|battle)\b/.test(line)
    : new RegExp('\\b' + tok + '\\b').test(line));
}

export function tryReturnStampedDiedThisTurnCards(
  state: GameState,
  players: readonly string[],
  tokens: readonly string[],
  entersTapped: boolean,
): MoveZoneStepHandlerResult | null {
  const turn = getCurrentTurnNumber(state);
  const picks: Array<{ pid: string; id: string }> = [];
  for (const pl of (state.players || []) as any[]) {
    const pid = String(pl?.id || '').trim();
    if (!players.includes(pid)) continue;
    for (const c of Array.isArray(pl.graveyard) ? pl.graveyard : []) {
      const from = String(c?.putIntoGraveyardFrom || c?.card?.putIntoGraveyardFrom || '').toLowerCase();
      if (from === 'battlefield' && Number(c?.putIntoGraveyardTurn) === turn && c?.id && typeMatches(c, tokens)) picks.push({ pid, id: String(c.id) });
    }
  }
  if (picks.length === 0) return null;
  let next = state;
  const log: string[] = [];
  const moved: any[] = [];
  const ids: string[] = [];
  for (const { pid, id } of picks) {
    const r = moveTargetedCardFromGraveyard(next, pid as PlayerID, id, { cardType: 'any' }, 'battlefield', pid as PlayerID, entersTapped || undefined);
    if (r.kind !== 'applied') continue;
    next = r.state;
    log.push(...r.log);
    moved.push(...(r.movedCards || []));
    ids.push(...(r.movedPermanentIds || []).map(String));
  }
  if (moved.length === 0) return null;
  return { applied: true, state: next, log, lastMovedCards: moved, ...(ids.length ? { lastMovedBattlefieldPermanentIds: ids } : {}) } as MoveZoneStepHandlerResult;
}
