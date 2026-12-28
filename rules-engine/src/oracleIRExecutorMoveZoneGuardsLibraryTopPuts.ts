/**
 * Origin parent: rules-engine/src/oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: leftover library-top / looked-card puts from residual dumps
 *   (Agonizing Memories, Bamboozle, Ransack, Drafna's Restoration,
 *   Sadistic Augermage) and "manifest one of those cards" from look-top
 *   (Write into Being).
 * Public: tryApplyMoveZoneGuardsFromLibraryTopPuts
 */

import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { findBoundCardZoneLocation, getChosenObjectIds, getTargetPlayerId } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveContextualCardToDestination } from './oracleIRExecutorMoveZoneContextualCardResolvers';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOps';
import { moveTargetedCardFromHandToLibrary } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { resolveAntecedentContextualCards } from './oracleIRLedgerCardAccess';
import { buildMoveZoneReplayMutations } from './oracleIRReplayMutations';
import { tryApplyManifestTopCardsOfLibrary } from './oracleIRExecutorManifestTopCardsOfLibrary';
import { tryApplyRevealedCardTypesMoveZoneGuard } from './oracleIRExecutorMoveZoneRevealedCardTypes';
import { tryApplyPerPlayerGraveyardMoveZoneGuard } from './oracleIRExecutorMoveZonePerPlayerGraveyard';

function cardId(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function targetPlayerIdOf(ctx: MoveZoneGuardArgs['ctx'], fallback = 'p2'): string {
  return String(getTargetPlayerId(ctx as any) || ctx.selectorContext?.targetPlayerId || ctx.targetPlayerId || fallback).trim();
}

function putCardsOnLibraryTop(
  state: MoveZoneGuardArgs['nextState'],
  playerId: string,
  cards: readonly any[],
): MoveZoneGuardArgs['nextState'] {
  const player = (state.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  if (!player) return state;
  const library = readPlayerZoneCards(state, playerId as PlayerID, player, 'library');
  const movingIds = new Set(cards.map(cardId).filter(Boolean));
  const remaining = library.filter((card) => !movingIds.has(cardId(card)));
  writePlayerZoneCards(state, playerId as PlayerID, player, 'library', [...cards, ...remaining]);
  return state;
}

export function tryApplyMoveZoneGuardsFromLibraryTopPuts(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const manifestTopCards = tryApplyManifestTopCardsOfLibrary(args);
  if (manifestTopCards) return manifestTopCards;
  const revealedCardTypes = tryApplyRevealedCardTypesMoveZoneGuard(args);
  if (revealedCardTypes) return revealedCardTypes;
  const perPlayerGy = tryApplyPerPlayerGraveyardMoveZoneGuard(args);
  if (perPlayerGy) return perPlayerGy;
  const { step, ctx, nextState, whatText } = args;
  const what = String(whatText || '').trim();
  const chosen = getChosenObjectIds(ctx);

  if (step.to === 'battlefield' && /^one of those cards$/i.test(what) && step.entersFaceDown === true) {
    const looked = [
      ...(Array.isArray(ctx.lastLookedCards) ? ctx.lastLookedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ...(resolveAntecedentContextualCards(ctx) as any[]),
    ];
    const seen = new Set<string>();
    const lookedInLibrary = looked.filter((card) => {
      const id = cardId(card);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      const location = findBoundCardZoneLocation(nextState, id);
      return location?.zone === 'library';
    });
    if (lookedInLibrary.length === 0) {
      return buildAppliedResult({ state: nextState, log: [`No looked card to manifest: ${step.raw}`] });
    }
    const preferred = chosen.find((id) => lookedInLibrary.some((card) => cardId(card) === id));
    if (!preferred && lookedInLibrary.length > 1 && ctx.interactivePlayerChoices === true) {
      return {
        applied: false,
        message: `Skipped move zone (needs a looked card): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const chosenCard = lookedInLibrary.find((card) => cardId(card) === preferred) || lookedInLibrary[0]!;
    const chosenId = cardId(chosenCard);
    const location = findBoundCardZoneLocation(nextState, chosenId);
    if (!location) {
      return buildAppliedResult({ state: nextState, log: [`Looked card unavailable: ${step.raw}`] });
    }
    const result = moveContextualCardToDestination(nextState, location, chosenId, 'battlefield', {
      controllerId: String(ctx.controllerId || location.playerId) as PlayerID,
      cardType: 'any',
      entersFaceDown: true,
      ctx,
      stepKind: 'move_zone',
    });
    if (result.kind !== 'applied') {
      return buildAppliedResult({ state: nextState, log: [`Could not manifest looked card: ${step.raw}`] });
    }
    const remaining = lookedInLibrary.filter((card) => cardId(card) !== chosenId);
    // lastMovedCards stays the unchosen remainder so "put the other" can bind it.
    // Replay must still record the card that actually entered the battlefield.
    const replayMutations = buildMoveZoneReplayMutations({
      step,
      fromZone: 'library',
      toZone: 'battlefield',
      movedCards: [chosenCard],
      movedPermanentIds: result.movedPermanentIds,
      state: result.state,
      ctx,
    });
    return buildAppliedResult({
      state: result.state,
      log: result.log || [`Manifested ${chosenId}`],
      lastMovedCards: remaining,
      movedBattlefieldPermanentIds: result.movedPermanentIds,
      replayMutations,
    });
  }

  if (step.to !== 'library') return undefined;

  if (/^two cards from target player's hand$/i.test(what) && step.libraryPlacement === 'top') {
    const playerId = targetPlayerIdOf(ctx);
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const handCards = readPlayerZoneCards(nextState, playerId as PlayerID, player, 'hand');
    const selected = (chosen.length > 0 ? chosen : handCards.map(cardId))
      .filter((id) => handCards.some((card) => cardId(card) === id))
      .slice(0, 2);
    if (selected.length === 0) {
      return buildAppliedResult({ state: nextState, log: [`No cards to put on library top: ${step.raw}`] });
    }
    if (chosen.length === 0 && handCards.length > 2 && ctx.interactivePlayerChoices === false) {
      // Non-interactive fallback proceeds with selected.slice(0, 2) below.
    }
    let working = nextState;
    const moved: any[] = [];
    for (const id of selected) {
      const result = moveTargetedCardFromHandToLibrary(working, playerId as PlayerID, id, 'top');
      if (result.kind !== 'applied') continue;
      working = result.state;
      const card = handCards.find((entry) => cardId(entry) === id);
      if (card) moved.push(card);
    }
    return buildAppliedResult({
      state: working,
      log: [`Put ${moved.length} card(s) on top of ${playerId}'s library`],
      lastMovedCards: moved,
    });
  }

  if (/^the rest of the revealed cards$/i.test(what) && step.libraryPlacement === 'top') {
    const revealed = Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : [];
    const playerId = String((revealed[0] as any)?.ownerId || (revealed[0] as any)?.owner || targetPlayerIdOf(ctx)).trim();
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const library = readPlayerZoneCards(nextState, playerId as PlayerID, player, 'library');
    const rest = revealed.filter((card) => library.some((entry) => cardId(entry) === cardId(card)));
    const working = putCardsOnLibraryTop(nextState, playerId, rest);
    return buildAppliedResult({
      state: working,
      log: [`Put ${rest.length} revealed card(s) on top of ${playerId}'s library`],
      lastMovedCards: rest,
    });
  }

  if (/^any number of them on the bottom and the rest on top$/i.test(what)) {
    const playerId = targetPlayerIdOf(ctx);
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const library = readPlayerZoneCards(nextState, playerId as PlayerID, player, 'library');
    const looked = Array.isArray(ctx.lastLookedCards) ? ctx.lastLookedCards : library.slice(0, 5);
    const lookedIds = looked.map(cardId).filter(Boolean);
    const bottomIds = new Set(chosen.filter((id) => lookedIds.includes(id)));
    const bottomCards = looked.filter((card) => bottomIds.has(cardId(card)));
    const topCards = looked.filter((card) => !bottomIds.has(cardId(card)));
    const lookedSet = new Set(lookedIds);
    const restLibrary = library.filter((card) => !lookedSet.has(cardId(card)));
    writePlayerZoneCards(nextState, playerId as PlayerID, player, 'library', [...topCards, ...restLibrary, ...bottomCards]);
    return buildAppliedResult({
      state: nextState,
      log: [`Reordered ${looked.length} looked card(s) in ${playerId}'s library`],
      lastMovedCards: looked,
    });
  }

  if (/^any number of target artifact cards from target player's graveyard$/i.test(what) && step.libraryPlacement === 'top') {
    const playerId = targetPlayerIdOf(ctx);
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const graveyard = readPlayerZoneCards(nextState, playerId as PlayerID, player, 'graveyard');
    const artifacts = graveyard.filter((card) => /artifact/i.test(String(card?.type_line || card?.card?.type_line || '')));
    const selected = (chosen.length > 0 ? chosen : artifacts.map(cardId))
      .filter((id) => artifacts.some((card) => cardId(card) === id));
    if (chosen.length === 0 && artifacts.length > 0) {
      return {
        applied: false,
        message: `Skipped move zone (needs artifact targets): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    let working = nextState;
    const moved: any[] = [];
    for (const id of selected) {
      const result = moveTargetedCardFromGraveyard(working, playerId as PlayerID, id, { cardType: 'artifact' }, 'library_top');
      if (result.kind !== 'applied') continue;
      working = result.state;
      const card = artifacts.find((entry) => cardId(entry) === id);
      if (card) moved.push(card);
    }
    return buildAppliedResult({
      state: working,
      log: [`Put ${moved.length} artifact card(s) on top of ${playerId}'s library`],
      lastMovedCards: moved,
    });
  }

  if (/^a card from each player's hand$/i.test(what) && step.libraryPlacement === 'top') {
    const players = resolvePlayers(nextState, { kind: 'each_player' }, ctx);
    let working = nextState;
    const moved: any[] = [];
    for (const playerId of players) {
      const player = (working.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
      const hand = readPlayerZoneCards(working, playerId, player, 'hand');
      if (hand.length === 0) continue;
      const preferred = chosen.find((id) => hand.some((card) => cardId(card) === id));
      if (!preferred && hand.length > 1 && ctx.interactivePlayerChoices === false) {
        // Non-interactive fallback proceeds with hand[0] below.
      }
      const id = preferred || cardId(hand[0]);
      const result = moveTargetedCardFromHandToLibrary(working, playerId, id, 'top');
      if (result.kind !== 'applied') continue;
      working = result.state;
      moved.push(hand.find((card) => cardId(card) === id) || hand[0]);
    }
    return buildAppliedResult({
      state: working,
      log: [`Each player put a card from hand on top of their library`],
      lastMovedCards: moved,
    });
  }

  return undefined;
}
