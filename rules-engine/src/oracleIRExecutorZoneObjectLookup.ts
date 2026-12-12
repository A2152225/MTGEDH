/**
 * Origin parent: oracleIRExecutorResolveQuantity.ts
 * Cluster moved: find a card after it left the battlefield, and read the
 * power of a bound creature or a named set that died this turn.
 * Public: findObjectByIdAcrossZones, readBoundCreaturePower, countNamedObjectsThatDiedThisTurn
 */

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

function sameId(left: unknown, right: string): boolean {
  return String(left || '').trim() === right;
}

export function findObjectByIdAcrossZones(state: GameState, idRaw: string): any | null {
  const id = String(idRaw || '').trim();
  if (!id) return null;

  const battlefield = Array.isArray(state.battlefield) ? state.battlefield : [];
  const onBoard = battlefield.find((perm: any) => sameId(perm?.id, id) || sameId(perm?.card?.id, id));
  if (onBoard) return onBoard;

  const zones = ['library', 'hand', 'graveyard', 'exile'] as const;
  for (const player of (state.players || []) as any[]) {
    for (const zone of zones) {
      const cards = Array.isArray(player?.[zone]) ? player[zone] : [];
      const found = cards.find((card: any) => sameId(card?.id, id) || sameId(card?.card?.id, id));
      if (found) return found;
    }
  }

  const zoneBags = (state as { zones?: Record<string, any> }).zones;
  if (zoneBags && typeof zoneBags === 'object') {
    for (const bag of Object.values(zoneBags)) {
      for (const zone of zones) {
        const cards = Array.isArray((bag as any)?.[zone]) ? (bag as any)[zone] : [];
        const found = cards.find((card: any) => sameId(card?.id, id) || sameId(card?.card?.id, id));
        if (found) return found;
      }
    }
  }

  return null;
}

function readPower(obj: any): number | null {
  const value = Number(obj?.power ?? obj?.card?.power);
  return Number.isFinite(value) ? Math.max(0, value) : null;
}

export function readBoundCreaturePower(state: GameState, ctx: OracleIRExecutionContext): number | null {
  const ids = [
    ctx.targetCreatureId,
    ctx.targetPermanentId,
    ctx.selectorContext?.targetCreatureId,
    ctx.selectorContext?.targetPermanentId,
    ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
    ...(Array.isArray(ctx.chosenObjectIds) ? ctx.chosenObjectIds : []),
  ].map((id) => String(id || '').trim()).filter(Boolean);

  for (const id of ids) {
    const power = readPower(findObjectByIdAcrossZones(state, id));
    if (power !== null) return power;
  }
  const moved = Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
  for (const card of moved) {
    const power = readPower(card);
    if (power !== null) return power;
  }
  return null;
}

function objectNamesNeedle(obj: any, needle: string): boolean {
  const name = String(obj?.name || obj?.card?.name || '').toLowerCase();
  const typeLine = String(obj?.type_line || obj?.card?.type_line || '').toLowerCase();
  return name.includes(needle) || typeLine.includes(needle);
}

/** "the number of Zubera that died this turn" and the same shape for any type word. */
export function countNamedObjectsThatDiedThisTurn(
  state: GameState,
  typeWord: string,
  source?: { readonly sourceId?: string; readonly sourceName?: string },
): number | null {
  const needle = String(typeWord || '').trim().toLowerCase();
  if (!needle) return null;
  const ids = (state as { creaturesDiedThisTurnIds?: readonly unknown[] }).creaturesDiedThisTurnIds;
  if (!Array.isArray(ids)) return null;
  const sourceId = String(source?.sourceId || '').trim();
  const sourceName = String(source?.sourceName || '').toLowerCase();
  let count = 0;
  for (const idRaw of ids) {
    const id = String(idRaw || '').trim();
    const obj = findObjectByIdAcrossZones(state, id);
    if (obj && objectNamesNeedle(obj, needle)) {
      count += 1;
      continue;
    }
    if (sourceId && id === sourceId && sourceName.includes(needle)) count += 1;
  }
  return count;
}
