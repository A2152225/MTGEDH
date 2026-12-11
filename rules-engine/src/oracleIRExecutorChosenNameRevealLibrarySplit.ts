// Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
// Cluster: Tunnel Vision's follow-up after "reveal until a card with that name".
// The other revealed cards go to the graveyard and the named card stays on top.
// Public entry: tryApplyChosenNameRevealLibrarySplit. Returns null when the move is not that split.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readRevealedCards } from './oracleIRExecutorRevealedCardsThisWay';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';

function chosenName(ctx: OracleIRExecutionContext): string {
  return String(ctx.selectorContext?.chosenCardName || ctx.chosenCardName || '').trim().toLowerCase();
}

function cardName(card: any): string {
  return String(card?.name || card?.card?.name || '').trim().toLowerCase();
}

function cardId(card: any): string {
  return String(card?.id || '').trim();
}

function revealingPlayerId(ctx: OracleIRExecutionContext, revealed: readonly any[]): PlayerID {
  const fromCard = String(revealed[0]?.ownerId || revealed[0]?.owner || '').trim();
  return (fromCard
    || String(ctx.lastTopLibraryOwnerId || '').trim()
    || String(ctx.targetPlayerId || ctx.selectorContext?.targetPlayerId || '').trim()) as PlayerID;
}

export function tryApplyChosenNameRevealLibrarySplit(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
): MoveZoneStepHandlerResult | null {
  const what = String((step.what as { text?: string })?.text || '').trim().toLowerCase();
  const isRest = what === 'the other revealed cards' || what === 'the rest of the revealed cards';
  const isNamed = what === 'the card with the chosen name';
  if (!isRest && !isNamed) return null;
  if (isRest && step.to !== 'graveyard') return null;
  if (isNamed && step.to !== 'library') return null;

  const name = chosenName(ctx);
  const revealed = readRevealedCards(ctx);
  const match = name ? revealed.find((card) => cardName(card) === name) : undefined;
  const playerId = revealingPlayerId(ctx, revealed);
  const player = (state.players || []).find((entry: any) => String(entry?.id || '') === playerId) as any;
  if (!playerId || !player) {
    return { applied: true, state, log: [`No library for the chosen-name reveal: ${step.raw}`] };
  }

  const library = readPlayerZoneCards(state, playerId, player, 'library');
  const graveyard = readPlayerZoneCards(state, playerId, player, 'graveyard');

  if (isNamed) {
    const matchId = cardId(match);
    const index = library.findIndex((card) => cardId(card) === matchId);
    if (!matchId || index < 0) {
      return { applied: true, state, log: [`Named card is not in the library: ${step.raw}`] };
    }
    if (index === 0) {
      return { applied: true, state, log: [`${playerId} leaves ${cardName(library[0]) || 'the named card'} on top`] };
    }
    const nextLibrary = [...library];
    const [named] = nextLibrary.splice(index, 1);
    nextLibrary.unshift(named);
    writePlayerZoneCards(state, playerId, player, 'library', nextLibrary);
    return { applied: true, state, log: [`${playerId} puts the card with the chosen name on top of their library`] };
  }

  const otherIds = new Set(
    revealed.filter((card) => card !== match && cardId(card) !== cardId(match)).map(cardId).filter(Boolean),
  );
  if (otherIds.size === 0) {
    return { applied: true, state, log: [`No other revealed cards: ${step.raw}`] };
  }
  const moved: any[] = [];
  const kept: any[] = [];
  for (const card of library) {
    const id = cardId(card);
    if (id && otherIds.has(id)) {
      moved.push(card);
      otherIds.delete(id);
    } else {
      kept.push(card);
    }
  }
  const matchId = cardId(match);
  const matchIndex = kept.findIndex((card) => cardId(card) === matchId);
  if (matchIndex > 0) {
    const [named] = kept.splice(matchIndex, 1);
    kept.unshift(named);
  }
  writePlayerZoneCards(state, playerId, player, 'library', kept);
  writePlayerZoneCards(state, playerId, player, 'graveyard', [...graveyard, ...moved]);
  return {
    applied: true,
    state,
    log: [`${playerId} puts ${moved.length} other revealed card(s) into their graveyard`],
  };
}
