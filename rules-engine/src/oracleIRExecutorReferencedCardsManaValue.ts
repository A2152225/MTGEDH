/**
 * Origin parent: oracleIRExecutorPlayerVariableAmount.ts
 * Cluster: total mana value of the cards this effect just moved or chose.
 * Public: sumManaValueOfReferencedCards
 */

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { ModifyPtRuntime } from './oracleIRExecutorModifyPtStepHandlers';
import { getCardManaValue } from './oracleIRExecutorPlayerExileUntilAmount';

function cardsMatchingIds(state: GameState, ids: readonly string[]): any[] {
  const wanted = new Set(ids.map((id) => String(id || '').trim()).filter(Boolean));
  if (wanted.size === 0) return [];
  const found: any[] = [];
  const consider = (card: any) => {
    const id = String(card?.id || card?.card?.id || '').trim();
    if (id && wanted.has(id)) found.push(card);
  };
  for (const permanent of state.battlefield || []) consider(permanent);
  for (const player of state.players || []) {
    for (const zone of ['hand', 'graveyard', 'library', 'exile'] as const) {
      const cards = (player as any)?.[zone];
      if (Array.isArray(cards)) {
        for (const card of cards) consider(card);
      }
    }
  }
  return found;
}

/** Other spells this controller has cast this turn, not the spell that is resolving. */
export function sumManaValueOfOtherSpellsCastThisTurn(
  state: GameState,
  ctx: OracleIRExecutionContext,
): number | null {
  const tracked = (state as { spellsCastThisTurn?: readonly any[] }).spellsCastThisTurn;
  if (!Array.isArray(tracked)) return null;
  const controllerId = String(ctx.controllerId || '').trim();
  const sourceId = String(ctx.sourceId || '').trim();
  let total = 0;
  for (const entry of tracked) {
    const casterId = String(entry?.casterId ?? entry?.playerId ?? entry?.controllerId ?? '').trim();
    if (controllerId && casterId && casterId !== controllerId) continue;
    const ids = [entry?.id, entry?.stackId, entry?.card?.id].map((id) => String(id || '').trim()).filter(Boolean);
    if (sourceId && ids.includes(sourceId)) continue;
    const manaValue = getCardManaValue(entry) ?? getCardManaValue(entry?.card);
    if (manaValue === null) continue;
    total += manaValue;
  }
  return Math.max(0, total);
}

/** "their total mana value" / the cards chosen or just moved by this effect. */
export function sumManaValueOfReferencedCards(
  state: GameState,
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime,
): number | null {
  const moved = [
    ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
  ];
  const chosenIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext.chosenObjectIds
    : [];
  const cards = moved.length > 0 ? moved : cardsMatchingIds(state, chosenIds);
  if (cards.length === 0) return null;
  let total = 0;
  let counted = 0;
  for (const card of cards) {
    const manaValue = getCardManaValue(card);
    if (manaValue === null) continue;
    total += manaValue;
    counted += 1;
  }
  return counted > 0 ? total : null;
}

function discardedCostCards(ctx: OracleIRExecutionContext, runtime?: ModifyPtRuntime): any[] {
  const seen = new Set<string>();
  const cards: any[] = [];
  for (const card of [
    ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime.lastDiscardedCards : []),
    ...(Array.isArray((ctx as { lastDiscardedCards?: readonly any[] }).lastDiscardedCards)
      ? (ctx as { lastDiscardedCards?: readonly any[] }).lastDiscardedCards!
      : []),
  ]) {
    const id = String(card?.id || '').trim();
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    cards.push(card);
  }
  return cards;
}

/** Cards discarded as a cost of this spell. An announced X of 0 discarded nothing. */
export function sumManaValueOfDiscardedCards(
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime,
): number | null {
  const cards = discardedCostCards(ctx, runtime);
  if (cards.length === 0) {
    const announced = Number(ctx.xValue);
    return Number.isFinite(announced) && announced <= 0 ? 0 : null;
  }
  let total = 0;
  let counted = 0;
  for (const card of cards) {
    const manaValue = getCardManaValue(card);
    if (manaValue === null) continue;
    total += manaValue;
    counted += 1;
  }
  return counted > 0 ? total : null;
}

export function latestDiscardedCostCard(
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime,
): any | null {
  const cards = discardedCostCards(ctx, runtime);
  return cards.length > 0 ? cards[cards.length - 1] : null;
}
