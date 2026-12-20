/**
 * Origin parent: rules-engine/src/oracleIRExecutorResolveQuantity.ts
 * Cluster: remaining canary amount phrases — Lesson graveyard damage, dinosaur
 *   greatest-power floor, and Mathemagics 2^X draws.
 * Public: tryResolveCanaryHoleAmount
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getCardTypeLineLower } from './oracleIRExecutorPlayerCardInspect';
import { readCurrentPower } from './oracleIRExecutorCurrentPowerToughness';

function normalize(text: string): string {
  return String(text || '')
    .replace(/\u2019/g, "'")
    .replace(/\u02e3/g, 'x')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function countLessonsInGraveyard(state: GameState, controllerId: string): number {
  const player = (state.players || []).find((entry) => String((entry as { id?: string }).id || '') === controllerId) as
    | { graveyard?: unknown[] }
    | undefined;
  const cards = Array.isArray(player?.graveyard) ? player.graveyard : [];
  return cards.filter((card) => /\blesson\b/i.test(getCardTypeLineLower(card))).length;
}

function greatestDinosaurPower(state: GameState, controllerId: string): number {
  const powers = ((state.battlefield || []) as unknown[])
    .filter((perm) => String((perm as { controller?: string }).controller || '') === controllerId)
    .filter((perm) => /\bdinosaur\b/i.test(getCardTypeLineLower(perm)))
    .map((perm) => readCurrentPower(state, perm))
    .filter((value): value is number => value !== null && Number.isFinite(value));
  return powers.length > 0 ? Math.max(...powers) : 0;
}

function playerLife(state: GameState, playerId: string): number | null {
  const mapped = Number((state as { life?: Record<string, unknown> }).life?.[playerId]);
  if (Number.isFinite(mapped)) return mapped;
  const player = (state.players || []).find((entry) => String((entry as { id?: string }).id || '') === playerId) as
    | { life?: number; lifeTotal?: number }
    | undefined;
  const life = Number(player?.life ?? player?.lifeTotal);
  return Number.isFinite(life) ? life : null;
}

function boundPlayerIds(state: GameState, ctx: OracleIRExecutionContext): string[] {
  const playerIds = new Set((state.players || []).map((entry) => String((entry as { id?: string }).id || '').trim()).filter(Boolean));
  const raw = [
    ...((ctx.selectorContext as { chosenObjectIds?: readonly string[] } | undefined)?.chosenObjectIds || []),
    ...((ctx.selectorContext as { targetPlayerIds?: readonly string[] } | undefined)?.targetPlayerIds || []),
    (ctx.selectorContext as { targetPlayerId?: string } | undefined)?.targetPlayerId,
    (ctx as { targetPlayerId?: string }).targetPlayerId,
    ...((Array.isArray((ctx as unknown as { targets?: unknown[] }).targets) ? (ctx as unknown as { targets: unknown[] }).targets : []) as unknown[]).map((entry) =>
      typeof entry === 'string' ? entry : String((entry as { id?: string })?.id || ''),
    ),
  ]
    .map((id) => String(id || '').trim())
    .filter((id) => playerIds.has(id));
  return Array.from(new Set(raw));
}

/** "the difference between those players' life totals" after two target players exchange life. */
export function tryResolveThosePlayersLifeDifference(
  state: GameState,
  ctx: OracleIRExecutionContext,
): number | null {
  const bound = boundPlayerIds(state, ctx);
  const ids = bound.length >= 2
    ? bound.slice(0, 2)
    : (state.players || []).length === 2
      ? (state.players || []).map((entry) => String((entry as { id?: string }).id || '').trim()).filter(Boolean)
      : [];
  if (ids.length < 2) return null;
  const left = playerLife(state, ids[0]);
  const right = playerLife(state, ids[1]);
  if (left === null || right === null) return null;
  return Math.abs(left - right);
}

export function tryResolveCanaryHoleAmount(
  state: GameState,
  controllerId: PlayerID,
  rawAmount: string,
  ctx: OracleIRExecutionContext,
): number | null {
  const raw = normalize(rawAmount).replace(/\s+cards?$/, '');
  if (raw === '2 plus the number of lesson cards in your graveyard') {
    return 2 + countLessonsInGraveyard(state, String(controllerId || ''));
  }
  if (raw === '2 or the greatest power among dinosaurs you control, whichever is greater') {
    return Math.max(2, greatestDinosaurPower(state, String(controllerId || '')));
  }
  if (raw === '2^x' || raw === '2x') {
    const xValue = Number(ctx.xValue);
    if (!Number.isFinite(xValue) || xValue < 0) return null;
    return 2 ** Math.floor(xValue);
  }
  if (raw === 'that excess damage' || raw === 'the excess damage') {
    const excess = Number((ctx as { lastExcessDamageDealtThisWay?: number }).lastExcessDamageDealtThisWay);
    if (!Number.isFinite(excess)) return null;
    return Math.max(0, Math.floor(excess));
  }
  return null;
}
