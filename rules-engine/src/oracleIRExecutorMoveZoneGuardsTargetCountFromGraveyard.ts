// Origin parent: oracleIRExecutorMoveZoneStepHandlers.ts
// Cluster moved: the applyMoveZoneStep selector guards starting at if (parsedTargetCountFromGraveyard) {
// Public entry symbol: tryApplyMoveZoneGuardsFromTargetCountFromGraveyard.

import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import {
  exileExactMatchingFromGraveyard,
  exileAllMatchingFromGraveyard,
  moveAllMatchingFromExile,
  moveAllMatchingFromHand,
  moveAllMatchingFromLibrary,
  putExactMatchingFromGraveyardOntoBattlefieldWithController,
  putAllMatchingFromExileOntoBattlefield,
  putAllMatchingFromExileOntoBattlefieldWithController,
  putAllMatchingFromGraveyardOntoBattlefield,
  putAllMatchingFromGraveyardOntoBattlefieldWithController,
  putAllMatchingFromHandOntoBattlefield,
  putAllMatchingFromHandOntoBattlefieldWithController,
  returnExactMatchingFromGraveyardToHand,
  returnAllMatchingFromGraveyardToHand,
  returnAllOwnedMatchingCardsToPlayerHand,
} from './oracleIRExecutorZoneOps';
import {
  findBoundCardZoneLocation,
  getChosenObjectIds,
  getOpponents,
  getTargetPlayerId,
  resolveMoveZoneGraveyardCount,
} from './oracleIRExecutorMoveZoneReferenceResolvers';
import { requiresExplicitControllerOverride } from './oracleIRExecutorMoveZoneContextualCardResolvers';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOps';

// "N target cards from <player>'s graveyard" when that graveyard holds exactly N cards: every card
// there must be chosen as a target (CR 601.2c needs N distinct legal targets), so the choice is forced.
function resolveForcedGraveyardTargetIds(
  state: MoveZoneGuardArgs['nextState'],
  playerId: string,
  requiredCount: number,
): string[] {
  if (!playerId || requiredCount <= 0) return [];
  const player = (state.players || []).find((entry) => String(entry?.id || '') === playerId);
  const graveyard: readonly unknown[] = player && Array.isArray(player.graveyard) ? player.graveyard : [];
  if (graveyard.length !== requiredCount) return [];
  const ids = graveyard.map((card) =>
    card && typeof card === 'object' && 'id' in card ? String(card.id || '').trim() : '',
  );
  return ids.every(Boolean) ? ids : [];
}

function resolveGraveyardOwnerFromChosenIds(
  state: MoveZoneGuardArgs['nextState'],
  preferredIds: readonly string[],
): string {
  for (const cardId of preferredIds) {
    const location = findBoundCardZoneLocation(state, cardId);
    if (location?.zone === 'graveyard' && location.playerId) {
      return String(location.playerId);
    }
  }
  return '';
}

export function tryApplyMoveZoneGuardsFromTargetCountFromGraveyard(args: MoveZoneGuardArgs): MoveZoneStepHandlerResult | undefined {
  const { state, step, ctx, log, controllerId, effectiveWithCounters, finalizeAppliedResult, attachmentResolution } = args;
  // Rebound locally: the per-opponent loops below reassign it and then return unconditionally,
  // so the caller never observes the intermediate states.
  let nextState = args.nextState;
  const {
    parsedCountFromGraveyard,
    parsedTargetCountFromGraveyard,
    parsedNTargetCardsFromOpponentOrPlayerGy,
  } = args.zoneQueries;
  const {
    parsedEachOpponentsGy,
    parsedEachOpponentsHand,
    parsedEachOpponentsExile,
    parsedTargetPlayerHand,
    parsedAllTypedCardsTargetPlayerOwns,
    parsedTargetPlayerLibrary,
    parsedTargetPlayerExile,
  } = args.referenceQueries;

  // Spurnmage Advocate: N target cards from (an|target) opponent's/player's GY → hand via bound targets.
  if (parsedNTargetCardsFromOpponentOrPlayerGy && step.to === 'hand') {
    const preferred = getChosenObjectIds(ctx);
    const requiredCount = parsedNTargetCardsFromOpponentOrPlayerGy.count;
    const boundGyChosen = preferred.filter((id) => findBoundCardZoneLocation(nextState, id)?.zone === 'graveyard');
    const gyChosen = boundGyChosen.length > 0
      ? boundGyChosen
      : resolveForcedGraveyardTargetIds(nextState, String(getTargetPlayerId(ctx) || ''), requiredCount);
    if (gyChosen.length === 0) {
      return {
        applied: false,
        message: `Skipped move zone (needs player card selection): ${step.raw}`,
        reason: 'player_choice_required',
        options: {
          classification: 'player_choice',
          metadata: {
            requiredCount,
            availableCount: 0,
            zone: 'graveyard',
            destination: 'hand',
          },
        },
      };
    }

    let targetPlayerId = getTargetPlayerId(ctx) || resolveGraveyardOwnerFromChosenIds(nextState, gyChosen);
    if (!targetPlayerId) {
      return {
        applied: false,
        message: `Skipped move zone (unsupported selector): ${step.raw}`,
        reason: 'unsupported_selector',
      };
    }

    const ownerGyIds = gyChosen.filter((id) => {
      const location = findBoundCardZoneLocation(nextState, id);
      return location?.zone === 'graveyard' && String(location.playerId) === String(targetPlayerId);
    });
    // CR 608.2b: bound targets that are still in that graveyard are returned even when fewer than N remain.
    if (ownerGyIds.length === 0) {
      return {
        applied: false,
        message: `Skipped move zone (needs player card selection): ${step.raw}`,
        reason: 'player_choice_required',
        options: {
          classification: 'player_choice',
          metadata: {
            requiredCount,
            availableCount: ownerGyIds.length,
            zone: 'graveyard',
            destination: 'hand',
            targetPlayerId,
          },
        },
      };
    }

    const cardIds = ownerGyIds.slice(0, requiredCount);
    let workingState = nextState;
    const combinedLog: string[] = [];
    const movedCards: any[] = [];
    for (const cardId of cardIds) {
      const ownerPlayer = (workingState.players || []).find((p: any) => p.id === targetPlayerId) as any;
      const before = (Array.isArray(ownerPlayer?.graveyard) ? ownerPlayer.graveyard : [])
        .find((card: any) => String(card?.id || '').trim() === cardId);
      const result = moveTargetedCardFromGraveyard(workingState, targetPlayerId as any, cardId, { cardType: 'any' }, 'hand');
      if (result.kind !== 'applied') {
        return {
          applied: false,
          message: `Skipped move zone (failed to move targeted card): ${step.raw}`,
          reason: 'impossible_action',
        };
      }
      workingState = result.state;
      combinedLog.push(...(result.log || []));
      if (before) movedCards.push(before);
    }
    return finalizeAppliedResult({
      kind: 'applied',
      state: workingState,
      log: combinedLog.length > 0 ? combinedLog : [`Returned ${cardIds.length} target graveyard card(s) to hand: ${step.raw}`],
      lastMovedCards: movedCards,
    } as any);
  }

  if (parsedTargetCountFromGraveyard) {
    const preferred = getChosenObjectIds(ctx);
    let targetPlayerId = getTargetPlayerId(ctx) || resolveGraveyardOwnerFromChosenIds(nextState, preferred);
    if (!targetPlayerId) {
      return {
        applied: false,
        message: `Skipped move zone (unsupported selector): ${step.raw}`,
        reason: 'unsupported_selector',
      };
    }

    if (step.to !== 'hand' && step.to !== 'exile' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    if (step.to === 'battlefield' && requiresExplicitControllerOverride(step)) {
      return {
        applied: false,
        message: `Skipped move zone (battlefield requires explicit control override): ${step.raw}`,
        reason: 'battlefield_requires_explicit_control_override',
      };
    }

    const preferredForOwner = preferred.filter((id) => {
      const location = findBoundCardZoneLocation(nextState, id);
      return location?.zone === 'graveyard' && String(location.playerId) === String(targetPlayerId);
    });

    // CR 608.2b: with fewer bound targets than the printed count (a target left its graveyard, or fewer were chosen),
    // the spell still moves the targets that remain legal instead of asking for more.
    const boundTargetCount = step.to !== 'battlefield' && preferredForOwner.length > 0
      ? Math.min(parsedTargetCountFromGraveyard.count, preferredForOwner.length)
      : parsedTargetCountFromGraveyard.count;
    const result =
      step.to === 'hand'
        ? returnExactMatchingFromGraveyardToHand(
            nextState,
            targetPlayerId,
            boundTargetCount,
            parsedTargetCountFromGraveyard.cardType,
            preferredForOwner,
          )
        : step.to === 'battlefield'
          ? putExactMatchingFromGraveyardOntoBattlefieldWithController(
              nextState,
              targetPlayerId,
              step.battlefieldController?.kind === 'owner_of_moved_cards' ? targetPlayerId : controllerId,
              parsedTargetCountFromGraveyard.count,
              parsedTargetCountFromGraveyard.cardType,
              step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed,
              attachmentResolution.kind === 'resolved' ? attachmentResolution.permanentId : undefined
            )
          : exileExactMatchingFromGraveyard(
              nextState,
              targetPlayerId,
              boundTargetCount,
              parsedTargetCountFromGraveyard.cardType,
              preferredForOwner,
            );

    if (result.kind === 'player_choice_required') {
      return {
        applied: false,
        message: `Skipped move zone (needs player card selection): ${step.raw}`,
        reason: 'player_choice_required',
        options: {
          classification: 'player_choice',
          metadata: {
            requiredCount: parsedTargetCountFromGraveyard.count,
            availableCount: result.available,
            zone: 'graveyard',
            destination: step.to,
            targetPlayerId,
          },
        },
      };
    }

    if (result.kind === 'impossible') {
      return {
        applied: false,
        message: `Skipped move zone (not enough matching cards): ${step.raw}`,
        reason: 'impossible_action',
        options: {
          persist: false,
          metadata: {
            requiredCount: parsedTargetCountFromGraveyard.count,
            availableCount: result.available,
            zone: 'graveyard',
            destination: step.to,
            targetPlayerId,
          },
        },
      };
    }

    return finalizeAppliedResult(result);
  }

  if (parsedTargetPlayerExile) {
    const targetPlayerId = getTargetPlayerId(ctx);
    if (!targetPlayerId) {
      return {
        applied: false,
        message: `Skipped move zone (unsupported selector): ${step.raw}`,
        reason: 'unsupported_selector',
      };
    }

    if (step.to !== 'hand' && step.to !== 'graveyard' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    if (requiresExplicitControllerOverride(step)) {
      return {
        applied: false,
        message: `Skipped move zone (battlefield requires explicit control override): ${step.raw}`,
        reason: 'battlefield_requires_explicit_control_override',
      };
    }

    const result =
      step.to === 'hand'
        ? moveAllMatchingFromExile(nextState, targetPlayerId, parsedTargetPlayerExile.cardType, 'hand')
        : step.to === 'graveyard'
          ? moveAllMatchingFromExile(nextState, targetPlayerId, parsedTargetPlayerExile.cardType, 'graveyard')
          : step.battlefieldController?.kind === 'owner_of_moved_cards'
            ? putAllMatchingFromExileOntoBattlefield(
                nextState,
                targetPlayerId,
                parsedTargetPlayerExile.cardType,
                step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
              )
            : putAllMatchingFromExileOntoBattlefieldWithController(
                nextState,
                targetPlayerId,
                controllerId,
                parsedTargetPlayerExile.cardType,
                step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
              );
    return finalizeAppliedResult(result);
  }

  if (parsedAllTypedCardsTargetPlayerOwns && step.to === 'hand') {
    const targetPlayerId = getTargetPlayerId(ctx);
    if (!targetPlayerId) {
      return {
        applied: false,
        message: `Skipped move zone (unsupported selector): ${step.raw}`,
        reason: 'unsupported_selector',
      };
    }
    const result = returnAllOwnedMatchingCardsToPlayerHand(
      nextState,
      targetPlayerId,
      parsedAllTypedCardsTargetPlayerOwns.cardType
    );
    return finalizeAppliedResult(result);
  }

  if (parsedTargetPlayerHand) {
    const targetPlayerId = getTargetPlayerId(ctx);
    if (!targetPlayerId) {
      return {
        applied: false,
        message: `Skipped move zone (unsupported selector): ${step.raw}`,
        reason: 'unsupported_selector',
      };
    }

    if (step.to !== 'exile' && step.to !== 'graveyard' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    if (requiresExplicitControllerOverride(step)) {
      return {
        applied: false,
        message: `Skipped move zone (battlefield requires explicit control override): ${step.raw}`,
        reason: 'battlefield_requires_explicit_control_override',
      };
    }

    const result =
      step.to === 'battlefield'
        ? step.battlefieldController?.kind === 'you'
          ? putAllMatchingFromHandOntoBattlefieldWithController(
              nextState,
              targetPlayerId,
              controllerId,
              parsedTargetPlayerHand.cardType,
              step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
            )
          : putAllMatchingFromHandOntoBattlefield(
              nextState,
              targetPlayerId,
              parsedTargetPlayerHand.cardType,
              step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
            )
        : moveAllMatchingFromHand(nextState, targetPlayerId, parsedTargetPlayerHand.cardType, step.to);
    return finalizeAppliedResult(result);
  }

  if (parsedTargetPlayerLibrary && step.to === 'exile') {
    const targetPlayerId = getTargetPlayerId(ctx);
    if (!targetPlayerId) {
      return {
        applied: false,
        message: `Skipped move zone (unsupported selector): ${step.raw}`,
        reason: 'unsupported_selector',
      };
    }
    const result = moveAllMatchingFromLibrary(
      nextState,
      targetPlayerId,
      parsedTargetPlayerLibrary.cardType,
      'exile'
    );
    return finalizeAppliedResult(result);
  }

  if (parsedCountFromGraveyard) {
    if (step.to !== 'hand' && step.to !== 'exile' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    const printedCount = resolveMoveZoneGraveyardCount(parsedCountFromGraveyard, ctx);
    // "Return two target cards from your graveyard": CR 608.2b, the bound targets still in that graveyard are moved
    // even when fewer than the printed count remain (or were chosen).
    const boundInGraveyard = /\btarget\b/i.test(String(step.raw || '')) && step.to !== 'battlefield'
      ? getChosenObjectIds(ctx).filter((id) => {
          const location = findBoundCardZoneLocation(nextState, id);
          return location?.zone === 'graveyard' && String(location.playerId) === String(controllerId);
        }).length
      : 0;
    const requiredCount = boundInGraveyard > 0 ? Math.min(printedCount, boundInGraveyard) : printedCount;

    const result =
      step.to === 'hand'
        ? returnExactMatchingFromGraveyardToHand(
            nextState,
            controllerId,
            requiredCount,
            parsedCountFromGraveyard.cardType,
            getChosenObjectIds(ctx)
          )
        : step.to === 'battlefield'
          ? putExactMatchingFromGraveyardOntoBattlefieldWithController(
              nextState,
              controllerId,
              controllerId,
              requiredCount,
              parsedCountFromGraveyard.cardType,
              step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed,
              attachmentResolution.kind === 'resolved' ? attachmentResolution.permanentId : undefined
            )
          : exileExactMatchingFromGraveyard(
              nextState,
              controllerId,
              requiredCount,
              parsedCountFromGraveyard.cardType,
              getChosenObjectIds(ctx),
            );

    if (result.kind === 'player_choice_required') {
      return {
        applied: false,
        message: `Skipped move zone (needs player card selection): ${step.raw}`,
        reason: 'player_choice_required',
        options: {
          classification: 'player_choice',
          metadata: {
            requiredCount,
            availableCount: result.available,
            zone: 'graveyard',
            destination: step.to,
          },
        },
      };
    }

    if (result.kind === 'impossible') {
      return {
        applied: false,
        message: `Skipped move zone (not enough matching cards): ${step.raw}`,
        reason: 'impossible_action',
        options: {
          persist: false,
          metadata: {
            requiredCount,
            availableCount: result.available,
            zone: 'graveyard',
            destination: step.to,
          },
        },
      };
    }

    return finalizeAppliedResult(result);
  }

  if (parsedEachOpponentsExile) {
    if (step.to !== 'hand' && step.to !== 'graveyard' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    if (requiresExplicitControllerOverride(step)) {
      return {
        applied: false,
        message: `Skipped move zone (battlefield requires explicit control override): ${step.raw}`,
        reason: 'battlefield_requires_explicit_control_override',
      };
    }

    for (const player of getOpponents(nextState, controllerId)) {
      const result =
        step.to === 'hand'
          ? moveAllMatchingFromExile(nextState, player.id, parsedEachOpponentsExile.cardType, 'hand')
          : step.to === 'graveyard'
            ? moveAllMatchingFromExile(nextState, player.id, parsedEachOpponentsExile.cardType, 'graveyard')
            : step.battlefieldController?.kind === 'owner_of_moved_cards'
              ? putAllMatchingFromExileOntoBattlefield(
                  nextState,
                  player.id,
                  parsedEachOpponentsExile.cardType,
                  step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
                )
              : putAllMatchingFromExileOntoBattlefieldWithController(
                  nextState,
                  player.id,
                  controllerId,
                  parsedEachOpponentsExile.cardType,
                  step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
                );
      nextState = result.state;
      log.push(...result.log);
    }

    return { applied: true, state: nextState, log };
  }

  if (parsedEachOpponentsGy) {
    if (step.to !== 'exile' && step.to !== 'hand' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    if (requiresExplicitControllerOverride(step)) {
      return {
        applied: false,
        message: `Skipped move zone (battlefield requires explicit control override): ${step.raw}`,
        reason: 'battlefield_requires_explicit_control_override',
      };
    }

    const gyMatchOptions = {
      putIntoGraveyardThisTurn: parsedEachOpponentsGy.putIntoGraveyardThisTurn,
      currentTurn: Number((nextState as any)?.turnNumber ?? (nextState as any)?.turn ?? (ctx as any)?.currentTurn ?? 3),
    };
    for (const player of getOpponents(nextState, controllerId)) {
      const result =
        step.to === 'hand'
          ? returnAllMatchingFromGraveyardToHand(nextState, player.id, parsedEachOpponentsGy.cardType, gyMatchOptions)
          : step.to === 'battlefield'
            ? step.battlefieldController?.kind === 'owner_of_moved_cards'
              ? putAllMatchingFromGraveyardOntoBattlefield(
                  nextState,
                  player.id,
                  parsedEachOpponentsGy.cardType,
                  step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed,
                  gyMatchOptions,
                )
              : putAllMatchingFromGraveyardOntoBattlefieldWithController(
                  nextState,
                  player.id,
                  controllerId,
                  parsedEachOpponentsGy.cardType,
                  step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed,
                  gyMatchOptions,
                )
            : exileAllMatchingFromGraveyard(nextState, player.id, parsedEachOpponentsGy.cardType, gyMatchOptions);
      nextState = result.state;
      log.push(...result.log);
    }

    return { applied: true, state: nextState, log };
  }

  if (parsedEachOpponentsHand) {
    if (step.to !== 'exile' && step.to !== 'graveyard' && step.to !== 'battlefield') {
      return {
        applied: false,
        message: `Skipped move zone (unsupported destination): ${step.raw}`,
        reason: 'unsupported_destination',
      };
    }

    if (requiresExplicitControllerOverride(step)) {
      return {
        applied: false,
        message: `Skipped move zone (battlefield requires explicit control override): ${step.raw}`,
        reason: 'battlefield_requires_explicit_control_override',
      };
    }

    // "..., then draws that many cards": each player's own number of cards moved.
    const countByPlayer: Record<string, number> = {};
    for (const player of getOpponents(nextState, controllerId)) {
      const result =
        step.to === 'battlefield'
          ? step.battlefieldController?.kind === 'you'
          ? putAllMatchingFromHandOntoBattlefieldWithController(
                nextState,
                player.id,
                controllerId,
                parsedEachOpponentsHand.cardType,
                step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
              )
            : putAllMatchingFromHandOntoBattlefield(
                nextState,
                player.id,
                parsedEachOpponentsHand.cardType,
                step.entersTapped, step.entersFaceDown, effectiveWithCounters, step.entersTransformed
              )
          : moveAllMatchingFromHand(nextState, player.id, parsedEachOpponentsHand.cardType, step.to);
      nextState = result.state;
      log.push(...result.log);
      const moved = (result as { movedCards?: readonly unknown[] }).movedCards;
      if (Array.isArray(moved)) countByPlayer[player.id] = moved.length;
    }

    return { applied: true, state: nextState, log, lastMovedCountByPlayer: countByPlayer };
  }


  return undefined;
}
