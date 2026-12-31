/**
 * socket/resolution-handlers/additionalCostPaymentResponseHandlers.ts
 *
 * Origin parent: server/src/socket/resolution.ts (handleStepResponse switch).
 * Cluster moved: the ADDITIONAL_COST_PAYMENT case - paying a spell's additional cost by discarding
 * (with Madness deferral), sacrificing (deferred to cast commit), removing counters, revealing,
 * beholding, or teamwork-tapping, plus the Bargain/Teamwork decline paths - and the cast restart
 * that follows each outcome.
 * Public entry symbols: handleAdditionalCostPaymentResponse.
 *
 * Terminal for the case: every original `break` becomes `return`.
 *
 * Wired through resolutionHandlerDeps. Must not import resolution.ts.
 */

import type { Server } from "socket.io";
import { appendEvent } from "../../db/index.js";
import { buildMadnessOptionChoiceStep, parseMadnessOffer } from "../madnessCastOffer.js";
import { applySpliceOntoArcane } from "../../state/modules/keywordPrintedSpecials.js";
import { updateCounters } from "../../state/modules/counters_tokens.js";
import { applyDeferredGraveyardEntryTriggers, pushCardToPlayerGraveyardWithReplacements } from "../../state/modules/graveyardEntryUtils.js";
import {
  ResolutionQueueManager,
  ResolutionStepType,
  type ResolutionStep,
  type ResolutionStepResponse,
} from "../../state/resolution/index.js";
import { tryHandlePayLifeAdditionalCostPayment } from "./payLifeAdditionalCostPaymentHandler.js";
import { tryHandleCyclingSacrificeAdditionalCostPayment } from "../interaction-handlers/cyclingSacrificeCost.js";
import { appendQueuedResolutionPromptEvent } from "../resolutionCloneQueuedPromptUtils.js";
import {
  appendCastSpellContinuationEvent,
  resumePlayerCastSpellFromHand,
} from "../resolutionSyntheticCastSocketUtils.js";
import { restartSpellCastAfterAdditionalCost } from "./spellCastRestartAfterAdditionalCost.js";
import { recordAdditionalCostRollback, stampDiscardedCostCards } from "../../state/modules/spellCastAdditionalCostRollback.js";
import { applyExileGraveyardAdditionalCost } from "../game-actions-handlers/exileGraveyardCastCost.js";
import { abandonSpellCastAdditionalCostsIfNotCast } from "./spellCastCancelRollback.js";
import { broadcastGame, emitToPlayer, getEffectivePower, getPlayerName } from "../util.js";
import { movePermanentToHand } from "../../state/modules/zones.js";
import { typeLineMatchesAdditionalCostFilter } from "../additionalCostTypeFilter.js";
import { resolveCasualtyPaymentFlags, stampOnCastKeywordFlags } from "../../state/modules/onCastKeywordPrompts.js";
import {
  validateCounterRemovalPaymentSelection,
  type NormalizedCounterRemovalPayment,
} from "./resolutionCounterRemovalPaymentSelection.js";

/** ADDITIONAL_COST_PAYMENT: apply the chosen additional cost, then restart the gated cast. */
export async function handleAdditionalCostPaymentResponse(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<void> {
  if (await tryHandlePayLifeAdditionalCostPayment(io, game, gameId, step, response)) return;
  if (await tryHandleCyclingSacrificeAdditionalCostPayment(io, game, gameId, step, response)) return;
  const pid = response.playerId;
  const stepData = step as any;
  const mandatory = Boolean(stepData.mandatory);

  const castArgs = stepData.castSpellFromHandArgs as any;
  const cardId = String(stepData.cardId || stepData.sourceId || castArgs?.cardId || '');
  const cardName = String(stepData.cardName || stepData.sourceName || 'Spell');
  const costType = String(stepData.costType || 'discard') as 'discard' | 'sacrifice' | 'return' | 'remove_counters' | 'reveal' | 'behold' | 'teamwork' | 'conspire' | 'exile_graveyard';
  const additionalCostKeyword = String(stepData.additionalCostKeyword || '').toLowerCase().trim();
  const isBargain = additionalCostKeyword === 'bargain';
  const isCasualty = additionalCostKeyword === 'casualty';
  const isConspire = additionalCostKeyword === 'conspire' || costType === 'conspire';

  const zones = (game.state as any)?.zones?.[pid];
  if (!zones || !Array.isArray(zones.hand)) {
    emitToPlayer(io, pid as any, 'error', { code: 'NO_ZONES', message: 'Player zones not found' });
    return;
  }

  const requestCastEffectId = String(stepData.effectId || stepData.sourceId || '').trim();
  const requestCastPending = requestCastEffectId
    ? (game.state as any)?.pendingSpellCasts?.[requestCastEffectId]
    : undefined;

  const sourceZoneRaw = String(castArgs?.fromZone || requestCastPending?.fromZone || 'hand').toLowerCase().trim();
  const spellSourceZone = sourceZoneRaw === 'exile'
    || sourceZoneRaw === 'graveyard'
    || sourceZoneRaw === 'library'
    || sourceZoneRaw === 'command'
    ? sourceZoneRaw
    : 'hand';

  const hand = Array.isArray((zones as any).hand) ? ((zones as any).hand as any[]) : [];
  const exile = Array.isArray((zones as any).exile) ? ((zones as any).exile as any[]) : [];
  const graveyard = Array.isArray((zones as any).graveyard) ? ((zones as any).graveyard as any[]) : [];
  const library = Array.isArray((game as any).libraries?.get?.(String(pid)))
    ? ((game as any).libraries.get(String(pid)) as any[])
    : (Array.isArray((zones as any).library) ? ((zones as any).library as any[]) : []);
  const command = Array.isArray((game.state as any)?.commandZone?.[String(pid)]?.commanderCards)
    ? ((game.state as any).commandZone[String(pid)].commanderCards as any[])
    : [];

  const sourceCards = spellSourceZone === 'exile'
    ? exile
    : spellSourceZone === 'graveyard'
      ? graveyard
      : spellSourceZone === 'library'
        ? library
        : spellSourceZone === 'command'
          ? command
          : hand;

  const cardInHand = hand.find((c: any) => c && c.id === cardId);
  const spellCard = cardInHand || sourceCards.find((c: any) => c && c.id === cardId);
  if (!spellCard) {
    emitToPlayer(io, pid as any, 'error', {
      code: spellSourceZone === 'hand' ? 'CARD_NOT_IN_HAND' : 'CARD_NOT_FOUND',
      message: spellSourceZone === 'hand' ? 'Card not found in hand' : `Card not found in ${spellSourceZone}`,
    });
    return;
  }

  let selectedIds: string[] = [];
  let removedCountersForCost: NormalizedCounterRemovalPayment = [];
  if (costType === 'remove_counters') {
    const validation = validateCounterRemovalPaymentSelection(game, String(pid), stepData, response.selections);
    if (validation.ok === false) {
      emitToPlayer(io, pid as any, 'error', { code: validation.code, message: validation.message });
      return;
    }
    removedCountersForCost = validation.selections;
  } else {
    selectedIds = (Array.isArray(response.selections) ? response.selections : [response.selections])
      .map((x: any) => String(x ?? ''))
      .filter(Boolean);
  }

  // Optional steps can be declined (empty selection or cancel) without error.
  // Used for Bargain and Teamwork.
  const noSelectionsProvided = costType === 'remove_counters'
    ? removedCountersForCost.length === 0
    : selectedIds.length === 0;
  if ((response.cancelled || noSelectionsProvided) && !mandatory) {
    if (costType === 'teamwork') {
      (spellCard as any).teamworkResolved = true;
      (spellCard as any).teamworkWasPaid = false;
      (spellCard as any).additionalCostPaid = true;
      (spellCard as any).additionalCostMethod = 'teamwork';
      if (requestCastPending) {
        requestCastPending.teamworkResolved = true;
        requestCastPending.teamworkWasPaid = false;
        requestCastPending.additionalCostPaid = true;
        requestCastPending.additionalCostMethod = 'teamwork';
      }

      const continuationPayload: Record<string, unknown> = {
        playerId: pid,
        resolvedStepId: String((step as any).id || ''),
        resolvedStepType: String((step as any).type || ''),
        cardId,
        ...(spellSourceZone === 'hand'
          ? {
              cardUpdates: {
                teamworkResolved: true,
                teamworkWasPaid: false,
                additionalCostPaid: true,
              },
            }
          : {}),
        ...(requestCastPending
          ? {
              effectId: requestCastEffectId,
              pendingSpellCast: {
                ...(requestCastPending || {}),
              },
            }
          : {}),
      };

      appendCastSpellContinuationEvent(gameId, game, continuationPayload);

      if (requestCastPending && requestCastEffectId) {
        delete (game.state as any).pendingSpellCasts[requestCastEffectId];
      }

      await restartSpellCastAfterAdditionalCost(io, gameId, String(pid), cardId, spellSourceZone, castArgs, requestCastPending);
      return;
    }

    if (isConspire) {
      (spellCard as any).conspireResolved = true;
      (spellCard as any).conspirePaid = false;
      (spellCard as any).additionalCostPaid = true;
      (spellCard as any).additionalCostMethod = 'conspire';
      if (requestCastPending) {
        requestCastPending.conspireResolved = true;
        requestCastPending.conspirePaid = false;
        requestCastPending.additionalCostPaid = true;
        requestCastPending.additionalCostMethod = 'conspire';
      }
    } else if (isCasualty) {
      (spellCard as any).casualtyResolved = true;
      (spellCard as any).casualtyPaid = false;
      if (requestCastPending) {
        requestCastPending.casualtyResolved = true;
        requestCastPending.casualtyPaid = false;
      }
    } else if (additionalCostKeyword === 'offering' || additionalCostKeyword === 'splice') {
      const flag = additionalCostKeyword === 'offering' ? 'offeringResolved' : 'spliceResolved';
      (spellCard as any)[flag] = true;
      if (requestCastPending) requestCastPending[flag] = true;
    } else if (!isBargain) return;
    // Mark Bargain as resolved (declined).
    if (isBargain) {
      (spellCard as any).bargainResolved = true;
      (spellCard as any).wasBargained = false;
      if (requestCastPending) {
        requestCastPending.bargainResolved = true;
        requestCastPending.wasBargained = false;
      }
    }

    const continuationPayload: Record<string, unknown> = {
      playerId: pid,
      resolvedStepId: String((step as any).id || ''),
      resolvedStepType: String((step as any).type || ''),
      cardId,
      ...(spellSourceZone === 'hand'
        ? {
            cardUpdates: isConspire
              ? { conspireResolved: true, conspirePaid: false, additionalCostPaid: true }
              : isCasualty
              ? { casualtyResolved: true, casualtyPaid: false }
              : {
              bargainResolved: true,
              wasBargained: false,
            },
          }
        : {}),
      ...(requestCastPending
        ? {
            effectId: requestCastEffectId,
            pendingSpellCast: {
              ...(requestCastPending || {}),
            },
          }
        : {}),
    };

    appendCastSpellContinuationEvent(gameId, game, continuationPayload);

    if (requestCastPending && requestCastEffectId) {
      delete (game.state as any).pendingSpellCasts[requestCastEffectId];
    }

    await restartSpellCastAfterAdditionalCost(io, gameId, String(pid), cardId, spellSourceZone, castArgs, requestCastPending);
    return;
  }

  if (response.cancelled) return;

  if (costType !== 'remove_counters' && selectedIds.length === 0) {
    emitToPlayer(io, pid as any, 'error', { code: 'INVALID_SELECTION', message: 'No selections provided' });
    return;
  }

  let discardedNames: string[] = [];
  let sacrificedNames: string[] = [];
  let removedCounterDescriptions: string[] = [];
  let revealedNames: string[] = [];
  const movedDiscardedCardsToGraveyard: any[] = [];
  const returnedPermanentsForCost: Array<{ permanent: any; ownerId: string }> = [];
  const movedDiscardedCardsToExile: any[] = [];
  const deferredMadnessPrompts: any[] = [];

  if (costType === 'discard') {
    zones.graveyard = zones.graveyard || [];
    zones.exile = zones.exile || [];
    const discardTrackingCtx = {
      state: game.state,
      libraries: (game as any).libraries,
      bumpSeq: typeof (game as any).bumpSeq === 'function' ? (game as any).bumpSeq.bind(game) : (() => {}),
      rng: (game as any).rng,
      gameId,
    } as any;
    const deferredGraveyardEntries: Array<{ card: any; ownerId: string; sourceZone: string }> = [];

    for (const discardId of selectedIds) {
      const idx = (zones.hand as any[]).findIndex((c: any) => c && c.id === discardId);
      if (idx === -1) continue;
      const discarded = (zones.hand as any[]).splice(idx, 1)[0];
      discardedNames.push(String(discarded?.name || 'Unknown'));

      const madnessOffer = parseMadnessOffer(String(discarded?.oracle_text || ''));
      if (madnessOffer) {
        const exiledCard = {
          ...discarded,
          zone: 'exile',
        };
        (zones.exile as any[]).push(exiledCard);
        movedDiscardedCardsToExile.push(exiledCard);
        deferredMadnessPrompts.push(buildMadnessOptionChoiceStep({
          playerId: String(pid),
          exiledCard,
          discarded,
        }));
        continue;
      }

      const enteredGraveyard = pushCardToPlayerGraveyardWithReplacements(discardTrackingCtx, String(pid), discarded, zones.graveyard as any[], {
        deferGraveyardTriggers: true,
      });
      if (enteredGraveyard) {
        const gyCard = (zones.graveyard as any[])[(zones.graveyard as any[]).length - 1];
        movedDiscardedCardsToGraveyard.push(gyCard);
        deferredGraveyardEntries.push({ card: gyCard, ownerId: String(pid), sourceZone: 'hand' });
      }
    }
    applyDeferredGraveyardEntryTriggers(discardTrackingCtx, deferredGraveyardEntries);

    zones.handCount = (zones.hand as any[]).length;
    zones.graveyardCount = (zones.graveyard as any[]).length;
    zones.exileCount = Array.isArray(zones.exile) ? zones.exile.length : 0;

    if (selectedIds.length > 0) {
      const stateAny = game.state as any;
      stateAny.discardedCardThisTurn = stateAny.discardedCardThisTurn || {};
      stateAny.discardedCardThisTurn[String(pid)] = true;
      stateAny.anyPlayerDiscardedCardThisTurn = true;
    }

    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${getPlayerName(game, pid)} discards ${discardedNames.join(', ')} as an additional cost to cast ${cardName}.`,
      ts: Date.now(),
    });
  } else if (costType === 'sacrifice') {
    // Defer the actual sacrifice until the cast commits to the stack.
    // Applying it here caused pay-then-abort (e.g. Altar's Reap): commander-zone
    // replacement from the sac blocked / aborted the cast restart while the
    // permanent was already gone.
    const battlefield = (game.state as any).battlefield || [];
    const deferredSacrificeIds: string[] = [];
    for (const permId of selectedIds) {
      const perm = battlefield.find((p: any) => p && p.id === permId);
      if (!perm) continue;
      if (String(perm?.controller || '') !== String(pid)) continue;
      deferredSacrificeIds.push(String(permId));
      sacrificedNames.push(String(perm?.card?.name || 'Unknown'));
    }
    if (deferredSacrificeIds.length === 0) {
      emitToPlayer(io, pid as any, 'error', {
        code: 'INVALID_SELECTION',
        message: 'Selected sacrifice permanent(s) are no longer available.',
      });
      return;
    }
    selectedIds = deferredSacrificeIds;
    (spellCard as any).pendingAdditionalCostSacrificeIds = deferredSacrificeIds.slice();
    if (requestCastPending) {
      requestCastPending.pendingAdditionalCostSacrificeIds = deferredSacrificeIds.slice();
    }

    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${getPlayerName(game, pid)} chooses to sacrifice ${sacrificedNames.join(', ')} as an additional cost to cast ${cardName}.`,
      ts: Date.now(),
    });
  } else if (costType === 'return') {
    const battlefield = Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [];
    const returnedNames: string[] = [];
    const bouncedIds: string[] = [];
    const filter = String(stepData.filter || 'creature').toLowerCase();
    for (const permId of selectedIds) {
      const perm = battlefield.find((entry: any) => entry && String(entry.id || '') === String(permId));
      if (!perm) continue;
      if (String(perm?.controller || '') !== String(pid)) continue;
      if (filter && !typeLineMatchesAdditionalCostFilter(perm?.card?.type_line || perm?.type_line, filter)) continue;
      const returnedSnapshot = JSON.parse(JSON.stringify(perm));
      if (!movePermanentToHand(game as any, String(permId))) continue;
      returnedPermanentsForCost.push({ permanent: returnedSnapshot, ownerId: String(perm?.owner || perm?.controller || pid) });
      bouncedIds.push(String(permId));
      returnedNames.push(String(perm?.card?.name || 'Unknown'));
    }
    if (bouncedIds.length === 0) {
      emitToPlayer(io, pid as any, 'error', {
        code: 'INVALID_SELECTION',
        message: 'Selected permanent(s) to return are no longer available.',
      });
      return;
    }
    selectedIds = bouncedIds;
    const isKickerReturn = String(castArgs?.alternateCostId || requestCastPending?.forcedAlternateCostId || '').toLowerCase() === 'kicker'
      || stepData.kickerReturnCreature === true
      || (spellCard as any).castWithKicker === true;
    if (isKickerReturn) {
      (spellCard as any).wasKicked = true;
      (spellCard as any).castWithKicker = true;
      if (requestCastPending) {
        requestCastPending.wasKicked = true;
        requestCastPending.forcedAlternateCostId = requestCastPending.forcedAlternateCostId || 'kicker';
      }
    }
    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${getPlayerName(game, pid)} returns ${returnedNames.join(', ')} to its owner's hand as an additional cost to ${isKickerReturn ? 'kick' : 'cast'} ${cardName}.`,
      ts: Date.now(),
    });
  } else if (costType === 'remove_counters') {
    const battlefield = Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [];
    for (const { permanentId, counterType, count } of removedCountersForCost) {
      const perm = battlefield.find((p: any) => String(p?.id || '') === String(permanentId));
      // castSpellContinuation saves this debit.
      updateCounters(game as any, permanentId, { [counterType]: -count }, { skipEventPersistence: true });
      removedCounterDescriptions.push(`${count} ${counterType} from ${perm?.card?.name || 'permanent'}`);
    }

    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${getPlayerName(game, pid)} removes ${removedCounterDescriptions.join(', ')} as an additional cost to cast ${cardName}.`,
      ts: Date.now(),
    });
  } else if (costType === 'reveal') {
    for (const revealId of selectedIds) {
      const revealed = (zones.hand as any[]).find((c: any) => c && String(c.id || '') === String(revealId));
      if (!revealed) continue;
      revealedNames.push(String(revealed?.name || 'Unknown'));
    }

    (spellCard as any).revealedCostCards = (zones.hand as any[])
      .filter((card: any) => selectedIds.some((id) => String(id) === String(card?.id || '')))
      .map((card: any) => ({
        id: card.id,
        name: card.name,
        power: card.power,
        toughness: card.toughness,
        mana_cost: card.mana_cost,
        type_line: card.type_line,
        colors: card.colors,
      }));
    if (revealedNames.length === 0) {
      emitToPlayer(io, pid as any, 'error', { code: 'CARD_NOT_IN_HAND', message: 'Selected reveal card not found in hand' });
      return;
    }

    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${getPlayerName(game, pid)} reveals ${revealedNames.join(', ')} as an additional cost to cast ${cardName}.`,
      ts: Date.now(),
    });
  } else if (costType === 'behold') {
    const chosenType = String(stepData.chosenCreatureType || (spellCard as any)?.chosenCreatureType || '').trim();
    const availableCardIds = new Set(
      (Array.isArray(stepData.availableCards) ? stepData.availableCards : [])
        .map((entry: any) => String(entry?.id || ''))
        .filter(Boolean),
    );
    const revealedNamesForBehold: string[] = [];
    const chosenNamesForBehold: string[] = [];

    for (const selectedId of selectedIds) {
      if (availableCardIds.has(String(selectedId))) {
        const revealed = (zones.hand as any[]).find((card: any) => card && String(card.id || '') === String(selectedId));
        if (revealed) {
          revealedNamesForBehold.push(String(revealed.name || 'Unknown'));
        }
        continue;
      }

      const battlefield = Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [];
      const permanent = battlefield.find((entry: any) => entry && String(entry.id || '') === String(selectedId));
      if (permanent) {
        chosenNamesForBehold.push(String(permanent?.card?.name || 'Unknown'));
      }
    }

    const beholdParts = [
      revealedNamesForBehold.length > 0 ? `reveals ${revealedNamesForBehold.join(', ')}` : '',
      chosenNamesForBehold.length > 0 ? `chooses ${chosenNamesForBehold.join(', ')}` : '',
    ].filter(Boolean);

    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${getPlayerName(game, pid)} beholds ${chosenType || 'creatures'} (${beholdParts.join(' and ') || 'none'}) as an additional cost to cast ${cardName}.`,
      ts: Date.now(),
    });

    (spellCard as any).beholdResolved = true;
    (spellCard as any).wasBeheld = true;
    if (chosenType) {
      (spellCard as any).chosenCreatureType = chosenType;
    }
    if (requestCastPending) {
      requestCastPending.beholdResolved = true;
      requestCastPending.wasBeheld = true;
      if (chosenType) {
        requestCastPending.chosenCreatureType = chosenType;
      }
    }
  } else if (costType === 'conspire' || isConspire) {
    const battlefield = Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [];
    const tappedNames: string[] = [];
    for (const permId of selectedIds) {
      const permanent = battlefield.find((entry: any) => entry && String(entry.id || '') === String(permId));
      if (!permanent) continue;
      (permanent as any).tapped = true;
      tappedNames.push(String(permanent?.card?.name || 'Creature'));
    }
    const paid = selectedIds.length === 2;
    (spellCard as any).conspireResolved = true;
    (spellCard as any).conspirePaid = paid;
    if (requestCastPending) {
      requestCastPending.conspireResolved = true;
      requestCastPending.conspirePaid = paid;
    }
    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: paid
        ? `${getPlayerName(game, pid)} conspires, tapping ${tappedNames.join(', ')} to copy ${cardName}.`
        : `${getPlayerName(game, pid)} declines conspire for ${cardName}.`,
      ts: Date.now(),
    });
  } else if (costType === 'teamwork') {
    const minPower = Math.max(0, Number(stepData.teamworkMinPower || 0));
    const battlefield = Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [];
    const tappedNames: string[] = [];
    let totalPower = 0;
    for (const permId of selectedIds) {
      const permanent = battlefield.find((entry: any) => entry && String(entry.id || '') === String(permId));
      if (!permanent) continue;
      (permanent as any).tapped = true;
      totalPower += getEffectivePower(permanent, game.state);
      tappedNames.push(String(permanent?.card?.name || 'Creature'));
    }
    const paid = selectedIds.length > 0 && totalPower >= minPower;
    (spellCard as any).teamworkResolved = true;
    (spellCard as any).teamworkWasPaid = paid;
    if (requestCastPending) {
      requestCastPending.teamworkResolved = true;
      requestCastPending.teamworkWasPaid = paid;
    }
    if (paid) {
      io.to(gameId).emit('chat', {
        id: `m_${Date.now()}`,
        gameId,
        from: 'system',
        message: `${getPlayerName(game, pid)} taps ${tappedNames.join(', ')} using teamwork to cast ${cardName}.`,
        ts: Date.now(),
      });
    } else {
      io.to(gameId).emit('chat', {
        id: `m_${Date.now()}`,
        gameId,
        from: 'system',
        message: `${getPlayerName(game, pid)} declines teamwork for ${cardName}.`,
        ts: Date.now(),
      });
    }
  }

  if (additionalCostKeyword === 'offering') {
    const battlefield = Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [];
    const creature = battlefield.find((entry: any) => entry && String(entry.id || '') === String(selectedIds[0] || ''));
    (spellCard as any).offeringResolved = true;
    (spellCard as any).offeringManaValue = Math.max(0, Number(creature?.card?.manaValue || creature?.card?.cmc || 0));
    (spellCard as any).offeringCreatureId = String(selectedIds[0] || '');
  }
  if (additionalCostKeyword === 'splice') {
    const spliceCard = (zones.hand as any[]).find((entry: any) => entry && String(entry.id || '') === String(selectedIds[0] || ''));
    if (spliceCard) applySpliceOntoArcane(spellCard, spliceCard);
    (spellCard as any).spliceResolved = true;
  }

  if (isBargain) {
    (spellCard as any).bargainResolved = true;
    (spellCard as any).wasBargained = true;
    if (requestCastPending) {
      requestCastPending.bargainResolved = true;
      requestCastPending.wasBargained = true;
    }
  } else if (isCasualty) {
    const casualtyFlags = resolveCasualtyPaymentFlags({
      step: stepData,
      spellCard,
      selectedIds,
      battlefield: Array.isArray((game.state as any).battlefield) ? (game.state as any).battlefield : [],
      powerOf: (perm: any) => {
        try { return getEffectivePower(perm, game.state); } catch { return Number(perm?.power || perm?.card?.power || 0) || 0; }
      },
    });
    stampOnCastKeywordFlags(spellCard, casualtyFlags);
    if (requestCastPending) {
      requestCastPending.casualtyResolved = true;
      requestCastPending.casualtyPaid = true;
      if (casualtyFlags.casualtyValue != null) requestCastPending.casualtyValue = casualtyFlags.casualtyValue;
      if (casualtyFlags.casualtyX) requestCastPending.casualtyX = true;
      if (casualtyFlags.casualtyCopyIsntLegendary) requestCastPending.casualtyCopyIsntLegendary = true;
      if (casualtyFlags.casualtyStartingLoyalty != null) requestCastPending.casualtyStartingLoyalty = casualtyFlags.casualtyStartingLoyalty;
    }
  } else if (costType === 'exile_graveyard') {
    applyExileGraveyardAdditionalCost(zones, spellCard, selectedIds);
    (spellCard as any).additionalCostPaid = true;
    (spellCard as any).additionalCostMethod = costType;
    if (requestCastPending) {
      requestCastPending.additionalCostPaid = true;
      requestCastPending.additionalCostMethod = costType;
    }
  } else if (costType !== 'behold') {
    // Mark as paid on the card, and resume the cast with an explicit payment marker to avoid re-prompt loops.
    (spellCard as any).additionalCostPaid = true;
    (spellCard as any).additionalCostMethod = costType;
    if (requestCastPending) {
      requestCastPending.additionalCostPaid = true;
      requestCastPending.additionalCostMethod = costType;
    }
  } else {
    (spellCard as any).additionalCostPaid = true;
    (spellCard as any).additionalCostMethod = 'behold';
    if (requestCastPending) {
      requestCastPending.additionalCostPaid = true;
      requestCastPending.additionalCostMethod = 'behold';
    }
  }

  if (costType === 'discard') {
    try {
      if (movedDiscardedCardsToGraveyard.length > 0) {
        appendEvent(gameId, (game as any).seq ?? 0, 'discardEffect', {
          playerId: pid,
          cardIds: movedDiscardedCardsToGraveyard.map((card: any) => String(card?.id || '')).filter(Boolean),
          destination: 'graveyard',
        });
      }

      if (movedDiscardedCardsToExile.length > 0) {
        appendEvent(gameId, (game as any).seq ?? 0, 'discardEffect', {
          playerId: pid,
          cardIds: movedDiscardedCardsToExile.map((card: any) => String(card?.id || '')).filter(Boolean),
          destination: 'exile',
        });
      }
    } catch {
      // ignore persistence failures
    }
  }

  if (costType === 'discard') {
    stampDiscardedCostCards(spellCard, [...movedDiscardedCardsToGraveyard, ...movedDiscardedCardsToExile]);
  }

  const continuationPayload: Record<string, unknown> = {
    playerId: pid,
    resolvedStepId: String((step as any).id || ''),
    resolvedStepType: String((step as any).type || ''),
    cardId,
    sacrificedPermanentIds: costType === 'sacrifice' ? selectedIds : [],
    // Intent only for replay bookkeeping; live sacrifice is deferred until cast commits.
    deferAdditionalCostSacrifice: costType === 'sacrifice',
    removedCountersForCost: costType === 'remove_counters' ? removedCountersForCost : [],
    revealedCardIdsForCost: costType === 'reveal' ? selectedIds : [],
    ...(spellSourceZone === 'hand'
      ? {
          cardUpdates: isCasualty
            ? {
                casualtyResolved: true,
                casualtyPaid: true,
                ...((spellCard as any).casualtyValue != null ? { casualtyValue: (spellCard as any).casualtyValue } : {}),
                ...((spellCard as any).casualtyX === true ? { casualtyX: true, casualtyCopyIsntLegendary: true, casualtyStartingLoyalty: (spellCard as any).casualtyStartingLoyalty } : {}),
              }
            : isBargain
            ? {
                bargainResolved: true,
                wasBargained: true,
              }
            : costType === 'teamwork'
              ? {
                  additionalCostPaid: true,
                  teamworkResolved: true,
                  teamworkWasPaid: (spellCard as any)?.teamworkWasPaid === true,
                }
            : costType === 'behold'
              ? {
                  additionalCostPaid: true,
                  beholdResolved: true,
                  wasBeheld: true,
                  ...(String(stepData.chosenCreatureType || (spellCard as any)?.chosenCreatureType || '').trim()
                    ? {
                        chosenCreatureType: String(stepData.chosenCreatureType || (spellCard as any)?.chosenCreatureType || '').trim(),
                      }
                    : {}),
                }
              : {
                  additionalCostPaid: true,
                  ...(additionalCostKeyword === 'offering'
                    ? {
                        offeringResolved: true,
                        offeringManaValue: (spellCard as any).offeringManaValue,
                        offeringCreatureId: (spellCard as any).offeringCreatureId,
                      }
                    : {}),
                  ...(additionalCostKeyword === 'splice'
                    ? {
                        spliceResolved: true,
                        spliceManaCost: (spellCard as any).spliceManaCost,
                        oracle_text: (spellCard as any).oracle_text,
                      }
                    : {}),
                  ...(costType === 'sacrifice'
                    ? { pendingAdditionalCostSacrificeIds: selectedIds.slice() }
                    : {}),
                  ...(costType === 'discard' && Array.isArray((spellCard as any)?.discardedCostCards)
                    ? { discardedCostCards: (spellCard as any).discardedCostCards }
                    : {}),
                  ...(costType === 'reveal' && Array.isArray((spellCard as any)?.revealedCostCards)
                    ? { revealedCostCards: (spellCard as any).revealedCostCards }
                    : {}),
                  ...(costType === 'return' && (
                    String(castArgs?.alternateCostId || requestCastPending?.forcedAlternateCostId || '').toLowerCase() === 'kicker'
                    || stepData.kickerReturnCreature === true
                    || (spellCard as any).wasKicked === true
                  ) ? { wasKicked: true, castWithKicker: true } : {}),
                },
        }
      : {}),
    ...(requestCastPending
      ? {
          effectId: requestCastEffectId,
          pendingSpellCast: {
            ...(requestCastPending || {}),
          },
        }
      : {}),
  };

  appendCastSpellContinuationEvent(gameId, game, continuationPayload);

  // CR 601.2 / 728: remember what was paid so cancelling at mana payment can undo it (any cast zone).
  recordAdditionalCostRollback(spellCard, {
    costType,
    ...(costType === 'discard' ? {
      discarded: [
        ...movedDiscardedCardsToGraveyard.map((card: any) => ({ cardId: String(card?.id || ''), zone: 'graveyard' as const })),
        ...movedDiscardedCardsToExile.map((card: any) => ({ cardId: String(card?.id || ''), zone: 'exile' as const })),
      ].filter((entry) => entry.cardId),
    } : {}),
    ...(costType === 'remove_counters' ? {
      countersRemoved: removedCountersForCost.map((entry: any) => ({
        permanentId: String(entry?.permanentId || ''), counterType: String(entry?.counterType || ''), count: Number(entry?.count || 0),
      })),
    } : {}),
    ...(costType === 'teamwork' || costType === 'conspire' || isConspire ? { tapped: selectedIds.map(String) } : {}),
    ...(costType === 'return' ? { returned: returnedPermanentsForCost } : {}),
  });
  appendCastSpellContinuationEvent(gameId, game, {
    playerId: pid,
    cardId,
    cardUpdates: {
      additionalCostRollback: (spellCard as any).additionalCostRollback,
      ...(Array.isArray((spellCard as any).exiledCostCards) ? { exiledCostCards: (spellCard as any).exiledCostCards } : {}),
      ...(spellSourceZone !== 'hand' && (spellCard as any).additionalCostPaid === true ? { additionalCostPaid: true } : {}),
      ...(spellSourceZone !== 'hand' && costType === 'sacrifice' ? { pendingAdditionalCostSacrificeIds: selectedIds.slice() } : {}),
    },
  });

  if (costType === 'return' && !(requestCastPending && Array.isArray((spellCard as any).lockedSpellTargets) && (spellCard as any).lockedSpellTargets.length > 0)) {
    if (requestCastPending && requestCastEffectId) {
      delete (game.state as any).pendingSpellCasts[requestCastEffectId];
    }
    await resumePlayerCastSpellFromHand(io, gameId, String(pid), {
      cardId,
      targets: {
        additionalCostPaid: true,
        additionalCostMethod: 'return',
        ...((spellCard as any).wasKicked === true ? { wasKicked: true, castWithKicker: true } : {}),
      },
      payment: Array.isArray(castArgs?.payment) ? castArgs.payment : undefined,
      xValue: Number.isFinite(castArgs?.xValue) ? Number(castArgs.xValue) : undefined,
      alternateCostId: String(castArgs?.alternateCostId || requestCastPending?.forcedAlternateCostId || ((spellCard as any).wasKicked === true ? 'kicker' : '')).trim() || undefined,
      convokeTappedCreatures: castArgs?.convokeTappedCreatures,
    });
    // The cast failed outright (e.g. not enough mana after kicking): put the returned creature back.
    abandonSpellCastAdditionalCostsIfNotCast(io, game, gameId, String(pid), spellCard);
    broadcastGame(io, game, gameId);
    return;
  }

  if (requestCastPending && requestCastEffectId) {
    delete (game.state as any).pendingSpellCasts[requestCastEffectId];
  }

  await restartSpellCastAfterAdditionalCost(io, gameId, String(pid), cardId, spellSourceZone, castArgs, requestCastPending);

  if (costType === 'discard' && deferredMadnessPrompts.length > 0) {
    const stateAny = game.state as any;
    const pendingSpellCasts = stateAny.pendingSpellCasts || {};
    const pendingSpellCastEntry = Object.entries(pendingSpellCasts).find(([, pendingCast]) => {
      const pendingCastAny = pendingCast as any;
      return String(pendingCastAny?.cardId || '') === cardId && String(pendingCastAny?.playerId || pid) === String(pid);
    }) as [string, any] | undefined;
    const queueAfterResume = ResolutionQueueManager.getQueue(gameId) as any;
    const pendingSpellQueueSteps = Array.isArray(queueAfterResume?.steps)
      ? queueAfterResume.steps.filter((queueStep: any) => {
          if (!queueStep) return false;
          const queueCardId = String(
            (queueStep as any)?.cardId ||
            (queueStep as any)?.spellCastContext?.cardId ||
            ''
          ).trim();
          return queueCardId === cardId;
        })
      : [];

    if (pendingSpellCastEntry && pendingSpellQueueSteps.length > 0) {
      const [pendingEffectId, pendingCast] = pendingSpellCastEntry;
      const updatedPendingCast = {
        ...(pendingCast || {}),
        queuedMadnessStepsAfterCast: deferredMadnessPrompts.map((prompt) => ({ ...(prompt as any) })),
      };

      pendingSpellCasts[pendingEffectId] = updatedPendingCast;
      appendCastSpellContinuationEvent(gameId, game, {
        playerId: pid,
        cardId,
        effectId: String(pendingEffectId),
        pendingSpellCast: updatedPendingCast,
        queuedResolutionSteps: pendingSpellQueueSteps.map((queueStep: any) => ({ ...(queueStep as any) })),
      });
    } else {
      const playerHand = Array.isArray((game.state as any)?.zones?.[String(pid)]?.hand)
        ? (game.state as any).zones[String(pid)].hand
        : [];
      const spellStillInHand = playerHand.some((entry: any) => String(entry?.id || '') === cardId);
      if (!spellStillInHand) {
        const queuedMadnessSteps = deferredMadnessPrompts.map((prompt) =>
          ResolutionQueueManager.addStep(gameId, {
            ...(prompt as any),
          } as any)
        );

        appendQueuedResolutionPromptEvent(game, gameId, {
          playerId: String(pid),
          sourceId: cardId,
          queuedResolutionSteps: queuedMadnessSteps.map((queuedStep: any) => ({ ...(queuedStep as any) })),
        });

        if (typeof (game as any).bumpSeq === 'function') {
          (game as any).bumpSeq();
        }
        broadcastGame(io, game, gameId);
      }
    }
  }
}
