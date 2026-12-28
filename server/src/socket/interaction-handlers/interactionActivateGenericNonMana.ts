/**
 * Origin parent: server/src/socket/interaction.ts
 *
 * Cluster moved: activateBattlefieldAbility generic non-mana if-body
 * (self-exile/sacrifice costs, targeting, stack, tutors).
 *
 * Public entry symbols: tryHandleActivateGenericNonMana.
 */

import type { PlayerID } from "../../../../shared/src/index.js";
import { graveyardCardsAreUntargetable } from '../../state/modules/graveyardTargetingRestriction.js';
import { appendEvent } from "../../db";
import { movePermanentToGraveyard } from "../../state/modules/counters_tokens.js";
import { markExhaustAbilityActivated } from "../../state/modules/keywordActivationState.js";
import { markPowerUpAbilityUsed } from "../../state/modules/marvelMechanicsHelpers.js";
import { isOnceDuringEachOfYourTurnActivatedEffect } from "../../../../rules-engine/src/stationPermanentUtils.js";
import { abilityTextIsOnceEachTurn, stampEquipOnceEachTurnOnStackItem } from "../../state/modules/equipOnceEachTurn.js";
import { triggerAbilityActivatedTriggers } from "../../state/modules/triggers/ability-activated.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { cardManaValue, parsePT, parseWordNumber } from "../../state/utils";
import { graveyardOwnerIdsForCardScope } from "../../rules-engine/targeting-handlers/targetingGraveyardCardClauseMatch.js";
import {
  canPermanentBeTargetedByPlayer,
  parseAbilityTargeting,
  parseTargetRequirements,
} from "../../rules-engine/targeting.js";
import { isPermanentCurrentlyAttacking } from "../../state/modules/triggeredAbilityBattlefieldTargetMatch.js";
import { broadcastGame, getPlayerName } from "../util";
import type { ActivateBattlefieldAbilityContext } from "./interactionActivateBattlefieldAbilityContext.js";
import { persistAbilityActivatedTriggerPushes } from "./interactionActivateBattlefieldAbilityHelpers.js";
import { notifySpellOrAbilityPutOnStack } from "../../state/modules/stackPutNotify.js";
import { payCommittedActivationEnergy } from "./activationEnergyCost.js";
import {
  matchesParsedGraveyardCardTargetType,
  persistQueuedBattlefieldAbilityStepActivation,
} from "./interactionActivationEventPersistence.js";
import type {
  ActivateGenericAbilityExtras,
  ActivateGenericAbilityMutationState,
} from "./interactionActivateGenericAbilityState.js";
import { applyDeferredCounterRemovals } from "./activationDeferredCounterRemoval.js";
import { applyDeferredLifePayment, lifePaymentShortfall } from "./activationDeferredLifePayment.js";
import { parseBattlefieldTargetManaValueLimit, permanentMeetsManaValueLimit, withBattlefieldTargetManaValueLimit } from "./activationBattlefieldTargetManaValue.js";
import { detectTutorEffect, parseSearchCriteria } from "./interactionTutorSearchCriteriaParsing.js";
import { reviewActivatedAbilityTargets } from "../../../../rules-engine/src/aiActivatedAbilityTargets.js";
import { buildActivatedAbilityValidTargets } from "../resolutionActivatedAbilityTargetingUtils.js";
import { buildDependentPlayerObjectTargets, parseDependentPlayerObjectTarget } from "./activatedDependentPlayerTargets.js";
import { paySelfSourceActivationCost, type SelfSourceCostKind } from "./activationSelfSourceCost.js";
import { residualReturnSelfToHand } from "./activationResidualSelfCosts.js";
import { addTargetStepWithChooser, chooserControlsTargets, opponentChoosesAllTargets } from "../opponentChosenTargets.js";
import { buildAttachTargetClauses, withAttachTargetFollowup } from "./activationAttachTargetClauses.js";
import {
  adjectiveCreatureTargetReqs,
  parseAdjectiveCreatureTarget,
  permanentMatchesAdjectiveCreatureTarget,
} from "./activatedAdjectiveCreatureTargets.js";

export async function tryHandleActivateGenericNonMana(
  ctx: ActivateBattlefieldAbilityContext,
  mut: ActivateGenericAbilityMutationState,
  extras: ActivateGenericAbilityExtras,
): Promise<boolean> {
  const {
    abilityText,
    requiresTap,
    requiresUntap,
    manaCost,
    requiresSelfExert,
    sacrificeType,
    isPowerUpActivation,
    powerUpAbilityIndex,
    selectedAbilityIndex,
    isExhaustActivation,
    isBoastAbility,
    oncePerTurnActivatedEffect,
    resolvedAbilityText,
    resolvedActivatedAbilityText,
  } = extras;
  let pendingLifePaymentForCost = mut.pendingLifePaymentForCost;
  let sacrificeSelfRemovalTargetId: string | undefined;
  // CR 602.2b: targets are chosen before costs are paid, so "Sacrifice/Exile this" waits.
  let deferredSelfSourceCost: SelfSourceCostKind | undefined;
  let selfSourceLastKnown: Record<string, any> | undefined;
  let persistedStackItemId = mut.persistedStackItemId;
  const tappedPermanentsForCost = mut.tappedPermanentsForCost;
  const sacrificedPermanentsForCost = mut.sacrificedPermanentsForCost;
  const pendingCounterRemovals = mut.pendingCounterRemovals;
  const removedCountersForCost = mut.removedCountersForCost;
  const {
    io,
    socket,
    game,
    gameId,
    pid,
    permanentId,
    abilityId,
    selectedXValue,
    splitSecondLockActive,
    battlefield,
    permanent,
    card,
    cardName,
  } = ctx;

    // Split Second: can't activate non-mana abilities.
    if (splitSecondLockActive) {
      socket.emit('error', {
        code: 'SPLIT_SECOND_LOCK',
        message: "Can't activate abilities while a spell with split second is on the stack.",
      });
      return true;
    }

    // Any targeted activated ability needs a legal permanent before costs are paid.
    // Removal will not spend that cost on your own permanents.
    {
      const removalText = String(resolvedAbilityText || abilityText || '');
      const board = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
      const review = reviewActivatedAbilityTargets(
        game.state as any,
        pid as PlayerID,
        removalText,
        board,
        String(permanentId || ''),
      );
      // "target creature with mana value X or less": no creature within the limit means nothing is paid (CR 602.2b).
      const earlyManaValueLimit = parseBattlefieldTargetManaValueLimit(removalText);
      const legalWithinManaValue = earlyManaValueLimit
        ? review.legal.filter((perm) => permanentMeetsManaValueLimit(perm, earlyManaValueLimit))
        : review.legal;
      if (review.requiresTarget && legalWithinManaValue.length === 0) {
        socket.emit('error', {
          code: 'NO_VALID_TARGETS',
          message: `${cardName}'s ability has no legal target.`,
        });
        return true;
      }
      const actor = (game.state?.players || []).find((player: any) => String(player?.id || '') === String(pid));
      if (actor?.isAI && review.removal && !review.bestThreat) {
        socket.emit('error', {
          code: 'NO_VALID_TARGETS',
          message: `${cardName} has no opposing permanent worth removing.`,
        });
        return true;
      }
      if (actor?.isAI && review.bestThreat) {
        sacrificeSelfRemovalTargetId = String(review.bestThreat.permanent.id || '');
      }
    }

    // Pay tap cost only after all other costs validate and any interactive prompts
    // (e.g., Phyrexian/hybrid payment choice) have been handled.
    if (requiresTap && !(permanent as any).tapped) {
      (permanent as any).tapped = true;
      tappedPermanentsForCost.push(String(permanentId));
    }

    // Pay {Q} untap cost: the source must be tapped and is untapped as part of paying.
    if (requiresUntap && (permanent as any).tapped) {
      (permanent as any).tapped = false;
    }

    // Exile the source as part of the activation cost (e.g., "Exile this creature").
    // Conservative: only support self-exile costs that don't include additional non-mana components.
    {
      const costStr = String(manaCost || '');
      const selfExileMatch = costStr.match(/\bexile\s+(?:~|this\b)[^,]*/i);

      if (selfExileMatch) {
        const remainingNonManaCostText = costStr
          .replace(/\{[^}]+\}/g, ' ')
          .replace(/\bexile\s+(?:~|this\b)[^,]*/gi, ' ')
          .replace(/[\s,]+/g, ' ')
          .trim();

        if (remainingNonManaCostText.length > 0) {
          socket.emit('error', {
            code: 'UNSUPPORTED_COST',
            message: `Cannot activate ${cardName}: exile-self cost with additional non-mana components is not supported yet (${remainingNonManaCostText}).`,
          });
          return true;
        }

        deferredSelfSourceCost = 'exile';
      }
    }

    // Sacrifice the source as part of the activation cost (e.g., "Sacrifice this artifact").
    // Conservative: only support self-sacrifice costs that don't include additional non-mana components.
    if (sacrificeType === 'self') {
      const costStr = String(manaCost || '');

      // Optional supported additional clause: "Pay N life" (non-interactive).
      // Use the deferred payment slot so we only pay life after the activation successfully completes.
      // (This avoids charging life if later validation fails.)
      {
        const costLower = costStr.toLowerCase();
        const payLifeMatch = costStr.match(/\bpay\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+life\b/i);
        if (payLifeMatch) {
          const multiple = (costLower.match(/\bpay\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+life\b/gi) || []).length;
          if (multiple > 1 || /\bor\b/i.test(costStr)) {
            socket.emit('error', {
              code: 'UNSUPPORTED_COST',
              message: `Cannot activate ${cardName}: pay-life costs with choices ("or") are not supported yet.`,
            });
            return true;
          }

          const raw = String(payLifeMatch[1] || '').trim();
          const n = parseWordNumber(raw, 1);
          if (!Number.isFinite(n) || n <= 0) {
            socket.emit('error', {
              code: 'UNSUPPORTED_COST',
              message: `Cannot activate ${cardName}: invalid life payment amount.`,
            });
            return true;
          }

          const currentLife = Number((game.state as any)?.life?.[pid] ?? 40);
          if (!Number.isFinite(currentLife) || currentLife < n) {
            socket.emit('error', {
              code: 'INSUFFICIENT_LIFE',
              message: `Cannot activate ${cardName}: need to pay ${n} life, but you only have ${Number.isFinite(currentLife) ? currentLife : 0}.`,
            });
            return true;
          }

          pendingLifePaymentForCost = n;
        }
      }

      const remainingNonManaCostText = costStr
        .replace(/\{[^}]+\}/g, ' ')
        .replace(/\bpay\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+life\b/gi, ' ')
        // Strip "Sacrifice ~" and "Sacrifice this ..." clauses.
        .replace(/\bsacrifice\s+(?:~|this\b)[^,]*/gi, ' ')
        // The discard prompt queues a non-empty hand; discarding an empty hand costs nothing.
        .replace(/\bdiscard\s+your\s+hand\b/gi, ' ')
        .replace(/[\s,]+/g, ' ')
        .trim();

      if (remainingNonManaCostText.length > 0) {
        socket.emit('error', {
          code: 'UNSUPPORTED_COST',
          message: `Cannot activate ${cardName}: sacrifice-self cost with additional non-mana components is not supported yet (${remainingNonManaCostText}).`,
        });
        return true;
      }

      deferredSelfSourceCost = 'sacrifice';
    }

    // Magosi: the remove-counter payer leaves "and return it to its owner's hand" for this source-only payer.
    if (!deferredSelfSourceCost && pendingCounterRemovals.length > 0 && residualReturnSelfToHand(String(manaCost || ''))) deferredSelfSourceCost = 'return_to_hand';

    // "Sacrifice enchanted creature" (Bloodfire Infusion) / "Sacrifice equipped creature": the permanent this source is
    // attached to. Only a permanent the activator controls can be sacrificed (CR 701.21a); it used to be skipped.
    let attachedSacrificeId: string | undefined;
    let attachedSacrificeSnapshot: Record<string, any> | undefined;
    if (/\bsacrifice\s+(?:the\s+)?(?:enchanted|equipped)\s+(?:creature|permanent|land|artifact)\b/i.test(String(manaCost || ''))) {
      const hostId = String((permanent as any)?.attachedTo || '').trim();
      const host = hostId ? ((game.state.battlefield || []) as any[]).find((perm: any) => String(perm?.id || '') === hostId) : undefined;
      if (!host || String(host.controller || '') !== String(pid)) {
        socket.emit('error', { code: 'SACRIFICE_NOT_AVAILABLE', message: `Cannot activate ${cardName}: you don't control the permanent it's attached to.` });
        return true;
      }
      attachedSacrificeId = hostId;
    }

    // Check if this is a tutor effect (searches library)
    // The announced X is part of the search criteria ("nonland card with mana value X", CR 107.3).
    const tutorInfo = detectTutorEffect(resolvedAbilityText);

    const activatedAbilityTextForStack = resolvedActivatedAbilityText;
    let autoSelectedPlayerTargetIds: string[] | undefined;
    // Target prompts carry the self-source cost and life payment; the continuation pays them.
    const deferredCostStepFields = {
      ...(typeof selectedXValue === 'number' ? { xValue: selectedXValue } : null),
      ...(deferredSelfSourceCost ? { deferredSelfSourceCost } : null),
      ...(pendingLifePaymentForCost > 0 ? { deferredLifePaymentForCost: pendingLifePaymentForCost } : null),
      ...(Number(mut.pendingEnergyPaymentForCost || 0) > 0 ? { deferredEnergyPaymentForCost: Number(mut.pendingEnergyPaymentForCost) } : null),
      ...(pendingCounterRemovals.length > 0 ? { deferredCounterRemovals: pendingCounterRemovals.map((entry) => ({ ...entry })) } : null),
      ...(attachedSacrificeId ? { deferredSacrificeChoiceIds: [attachedSacrificeId] } : null),
    };
    const payDeferredSelfSourceCostNow = (): boolean => {
      if (attachedSacrificeId) {
        const paidHost = paySelfSourceActivationCost(game, gameId, String(pid), attachedSacrificeId, 'sacrifice', cardName);
        if (!paidHost.ok) {
          socket.emit('error', { code: paidHost.code, message: paidHost.message });
          return false;
        }
        sacrificedPermanentsForCost.push(attachedSacrificeId);
        attachedSacrificeSnapshot = paidHost.snapshot;
        attachedSacrificeId = undefined;
      }
      if (!deferredSelfSourceCost) return true;
      const paid = paySelfSourceActivationCost(game, gameId, String(pid), String(permanentId), deferredSelfSourceCost, cardName);
      if (!paid.ok) {
        socket.emit('error', { code: paid.code, message: paid.message });
        return false;
      }
      if (deferredSelfSourceCost === 'sacrifice') sacrificedPermanentsForCost.push(String(permanentId));
      else if (deferredSelfSourceCost === 'return_to_hand') mut.returnedSelfToHandForCost = String(permanentId);
      else mut.exiledSelfForCost = String(permanentId);
      selfSourceLastKnown = paid.snapshot;
      deferredSelfSourceCost = undefined;
      return true;
    };

    const parsedFromOracle = parseTargetRequirements(resolvedAbilityText, {
      gameState: game.state,
      controllerId: String(pid),
      sourceName: cardName,
      sourcePermanent: permanent,
      xValue: selectedXValue,
    });
    const adjectiveCreatureTarget = parsedFromOracle.needsTargets ? null : parseAdjectiveCreatureTarget(resolvedAbilityText);
    const parsedGraveyardTargetReqs = adjectiveCreatureTarget
      ? { ...parsedFromOracle, ...adjectiveCreatureTargetReqs(adjectiveCreatureTarget) }
      : parsedFromOracle;
    const hasParsedGraveyardTargets = parsedGraveyardTargetReqs.needsTargets
      && Array.isArray(parsedGraveyardTargetReqs.targetTypes)
      && parsedGraveyardTargetReqs.targetTypes.length > 0
      && parsedGraveyardTargetReqs.targetTypes.every((targetType) => String(targetType || '').toLowerCase().startsWith('graveyard_'));

    if (hasParsedGraveyardTargets) {
      const players = Array.isArray(game.state?.players) ? game.state.players : [];
      const graveyardOwnerIds = graveyardOwnerIdsForCardScope(
        parsedGraveyardTargetReqs.graveyardScope,
        players.filter((player: any) => player?.id).map((player: any) => String(player.id)),
        String(pid),
      );
      const maxManaValue = typeof parsedGraveyardTargetReqs.targetFilterMaxManaValue === 'number'
        ? Number(parsedGraveyardTargetReqs.targetFilterMaxManaValue)
        : undefined;
      const exactManaValue = typeof (parsedGraveyardTargetReqs as any).targetFilterExactManaValue === 'number'
        ? Number((parsedGraveyardTargetReqs as any).targetFilterExactManaValue)
        : undefined;
      const minManaValue = typeof (parsedGraveyardTargetReqs as any).targetFilterMinManaValue === 'number'
        ? Number((parsedGraveyardTargetReqs as any).targetFilterMinManaValue)
        : undefined;
      const totalPowerLimit = typeof parsedGraveyardTargetReqs.targetTotalPowerLimit === 'number'
        ? Number(parsedGraveyardTargetReqs.targetTotalPowerLimit)
        : undefined;
      const validTargets = graveyardOwnerIds.flatMap((ownerId) => {
        const graveyard = Array.isArray((game.state as any)?.zones?.[ownerId]?.graveyard)
          ? (game.state as any).zones[ownerId].graveyard
          : [];
        if (graveyardCardsAreUntargetable(game.state, String(pid), String(ownerId))) return [];
        return graveyard
          .filter((card: any) => {
            if (!parsedGraveyardTargetReqs.targetTypes.some((targetType) => matchesParsedGraveyardCardTargetType(card, String(targetType)))) {
              return false;
            }
            if (typeof exactManaValue === 'number' && Number.isFinite(exactManaValue) && cardManaValue(card) !== exactManaValue) {
              return false;
            }
            if (typeof minManaValue === 'number' && Number.isFinite(minManaValue) && cardManaValue(card) < minManaValue) {
              return false;
            }
            if (typeof maxManaValue === 'number' && Number.isFinite(maxManaValue) && cardManaValue(card) > maxManaValue) {
              return false;
            }
            if (typeof totalPowerLimit === 'number' && Number.isFinite(totalPowerLimit) && totalPowerLimit > 0) {
              const typeLine = String(card?.type_line || '').toLowerCase();
              const cardPower = typeLine.includes('creature') ? parsePT(card?.power) : 0;
              if (cardPower > totalPowerLimit) {
                return false;
              }
            }
            return true;
          })
          .map((card: any) => ({
            id: String(card.id),
            name: card.name || 'Card',
            type: 'graveyard_card',
            controller: ownerId,
            zoneOwnerId: ownerId,
            imageUrl: card.image_uris?.small || card.image_uris?.normal,
          }));
      });

      if (validTargets.length < parsedGraveyardTargetReqs.minTargets) {
        socket.emit('error', {
          code: 'NO_VALID_TARGETS',
          message: `${cardName}'s ability requires at least ${parsedGraveyardTargetReqs.minTargets} graveyard target(s) but only ${validTargets.length} are available.`,
        });
        return true;
      }

      const useGraveyardSelection = typeof totalPowerLimit === 'number' && Number.isFinite(totalPowerLimit) && totalPowerLimit > 0;
      const zoneOwnerIds = Array.from(new Set(validTargets.map((target: any) => String(target?.zoneOwnerId || target?.controller || '')).filter(Boolean)));
      const queuedStep = useGraveyardSelection
        ? {
            type: ResolutionStepType.GRAVEYARD_SELECTION,
            playerId: pid as PlayerID,
            sourceId: permanentId,
            sourceName: cardName,
            sourceImage: (permanent as any).card?.image_uris?.small || (permanent as any).card?.image_uris?.normal,
            title: cardName,
            description: `Choose ${parsedGraveyardTargetReqs.targetDescription} for ${cardName}`,
            mandatory: parsedGraveyardTargetReqs.minTargets > 0,
            validTargets,
            targetTypes: parsedGraveyardTargetReqs.targetTypes,
            minTargets: parsedGraveyardTargetReqs.minTargets,
            maxTargets: parsedGraveyardTargetReqs.maxTargets,
            targetDescription: parsedGraveyardTargetReqs.targetDescription,
            targetPlayerId: zoneOwnerIds.length === 1 ? zoneOwnerIds[0] : undefined,
            destination: 'battlefield',
            totalPowerLimit,
            battlefieldAbilityTargetSelection: true,
            permanentId,
            abilityId,
            cardName,
            abilityText: resolvedAbilityText,
            activatedAbilityText: activatedAbilityTextForStack,
            tappedPermanentsForCost,
            ...(requiresSelfExert ? { requiresSelfExertForCost: true } : null),
            ...deferredCostStepFields,
          }
        : {
            type: ResolutionStepType.TARGET_SELECTION,
            playerId: pid as PlayerID,
            sourceId: permanentId,
            sourceName: cardName,
            sourceImage: (permanent as any).card?.image_uris?.small || (permanent as any).card?.image_uris?.normal,
            description: `Choose ${parsedGraveyardTargetReqs.targetDescription} for ${cardName}`,
            mandatory: parsedGraveyardTargetReqs.minTargets > 0,
            validTargets,
            targetTypes: parsedGraveyardTargetReqs.targetTypes,
            minTargets: parsedGraveyardTargetReqs.minTargets,
            maxTargets: parsedGraveyardTargetReqs.maxTargets,
            targetDescription: parsedGraveyardTargetReqs.targetDescription,
            battlefieldAbilityTargetSelection: true,
            permanentId,
            abilityId,
            cardName,
            abilityText: resolvedAbilityText,
            activatedAbilityText: activatedAbilityTextForStack,
            tappedPermanentsForCost,
            ...(requiresSelfExert ? { requiresSelfExertForCost: true } : null),
            ...deferredCostStepFields,
          };
      const targetStep = addTargetStepWithChooser(gameId, game, String(pid), {
        chosenByOpponent: opponentChoosesAllTargets(resolvedAbilityText),
        restrictToChooserControlled: chooserControlsTargets(resolvedAbilityText),
      }, undefined, queuedStep);

      if (typeof game.bumpSeq === 'function') {
        game.bumpSeq();
      }

      persistQueuedBattlefieldAbilityStepActivation({
        gameId,
        game,
        playerId: String(pid),
        permanentId: String(permanentId),
        abilityId: String(abilityId),
        cardName,
        abilityText: resolvedAbilityText,
        activatedAbilityText: activatedAbilityTextForStack,
        tappedPermanents: tappedPermanentsForCost,
        queuedStep: {
          ...queuedStep,
          id: String((targetStep as any).id || ''),
        },
      });

      broadcastGame(io, game, gameId);
      return true;
    }

    const parsedTargetTypes = Array.isArray(parsedGraveyardTargetReqs.targetTypes)
      ? parsedGraveyardTargetReqs.targetTypes
      : [];
    const parsedTargetTypesArePlayersOnly = parsedTargetTypes.length > 0
      && parsedTargetTypes.every((targetType) => {
        const normalized = String(targetType || '').toLowerCase();
        return normalized === 'player' || normalized === 'opponent';
      });
    // Queue TARGET_SELECTION for any parsed non-graveyard target reqs (any target,
    // creature subtypes / subtype unions, multi-target lists, players). Previously
    // only multi-target / players-only fired here, so Triskelion / Swarmyard /
    // Villainous Hideout stacked with empty targets and IR all-or-nothing failed.
    const hasParsedEffectTargetSelection = parsedGraveyardTargetReqs.needsTargets
      && parsedTargetTypes.length > 0
      && !hasParsedGraveyardTargets;

    if (hasParsedEffectTargetSelection) {
      const dependentPlayerTarget = parseDependentPlayerObjectTarget(resolvedAbilityText);
      let uniqueTargets = buildActivatedAbilityValidTargets(
        game,
        String(pid),
        withBattlefieldTargetManaValueLimit(parsedGraveyardTargetReqs, resolvedAbilityText),
        { sourcePermanentId: String(permanentId), abilityText: resolvedAbilityText, sourceTapCost: Boolean(requiresTap) },
      ).map((target) => ({
        id: String(target.id),
        label: target.name || String(target.id),
        name: target.name || String(target.id),
        description: target.type === 'player' ? 'Player' : (target as any).typeLine || target.type || 'Permanent',
        imageUrl: target.imageUrl,
        type: target.type,
        controller: target.controller,
        zoneOwnerId: target.zoneOwnerId,
        life: target.life,
        isOpponent: target.isOpponent,
        tapped: (target as any).tapped === true,
        typeLine: (target as any).typeLine,
      }));
      if (adjectiveCreatureTarget) {
        const board = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
        uniqueTargets = uniqueTargets.filter((target) => {
          const perm = board.find((entry: any) => String(entry?.id || '') === String(target.id || ''));
          return permanentMatchesAdjectiveCreatureTarget(perm, adjectiveCreatureTarget, board);
        });
      }
      if (dependentPlayerTarget) uniqueTargets = buildDependentPlayerObjectTargets(game, String(pid), dependentPlayerTarget);
      // "Attach target A to target B": two targets, chosen one after the other (CR 115.1).
      const attachClauses = dependentPlayerTarget ? null : buildAttachTargetClauses(game, String(pid), resolvedAbilityText);
      if (attachClauses) uniqueTargets = attachClauses[1].validTargets.length > 0 ? attachClauses[0].validTargets : [];

      if (uniqueTargets.length < parsedGraveyardTargetReqs.minTargets) {
        socket.emit('error', {
          code: 'NO_VALID_TARGETS',
          message: `${cardName}'s ability requires at least ${parsedGraveyardTargetReqs.minTargets} target(s) but only ${uniqueTargets.length} are available.`,
        });
        return true;
      }

      const autoSelectSinglePlayerTarget = parsedTargetTypesArePlayersOnly
        && !dependentPlayerTarget
        && uniqueTargets.length === 1
        && Number(parsedGraveyardTargetReqs.minTargets || 0) <= 1
        && Number(parsedGraveyardTargetReqs.maxTargets ?? 1) <= 1;
      if (autoSelectSinglePlayerTarget) {
        autoSelectedPlayerTargetIds = uniqueTargets.map((target) => String(target.id || '').trim()).filter(Boolean);
      } else {
      const queuedStep = withAttachTargetFollowup(attachClauses, {
        type: ResolutionStepType.TARGET_SELECTION,
        playerId: pid as PlayerID,
        sourceId: permanentId,
        sourceName: cardName,
        sourceImage: (permanent as any).card?.image_uris?.small || (permanent as any).card?.image_uris?.normal,
        description: `Choose ${dependentPlayerTarget?.description || parsedGraveyardTargetReqs.targetDescription} for ${cardName}`,
        mandatory: parsedGraveyardTargetReqs.minTargets > 0,
        validTargets: uniqueTargets,
        targetTypes: dependentPlayerTarget ? [String(dependentPlayerTarget.objectEntry.split(' ').pop())] : parsedGraveyardTargetReqs.targetTypes,
        minTargets: parsedGraveyardTargetReqs.minTargets,
        maxTargets: parsedGraveyardTargetReqs.maxTargets,
        targetDescription: dependentPlayerTarget?.description || parsedGraveyardTargetReqs.targetDescription,
        ...(dependentPlayerTarget ? { dependentPlayerTargetFromController: true } : null),
        battlefieldAbilityTargetSelection: true,
        permanentId,
        abilityId,
        cardName,
        abilityText: resolvedAbilityText,
        activatedAbilityText: activatedAbilityTextForStack,
        tappedPermanentsForCost,
        ...(requiresSelfExert ? { requiresSelfExertForCost: true } : null),
        ...deferredCostStepFields,
      });
      const targetStep = addTargetStepWithChooser(gameId, game, String(pid), {
        chosenByOpponent: opponentChoosesAllTargets(resolvedAbilityText),
        restrictToChooserControlled: chooserControlsTargets(resolvedAbilityText),
      }, undefined, queuedStep);

      if (typeof game.bumpSeq === 'function') {
        game.bumpSeq();
      }

      persistQueuedBattlefieldAbilityStepActivation({
        gameId,
        game,
        playerId: String(pid),
        permanentId: String(permanentId),
        abilityId: String(abilityId),
        cardName,
        abilityText: resolvedAbilityText,
        activatedAbilityText: activatedAbilityTextForStack,
        tappedPermanents: tappedPermanentsForCost,
        queuedStep: {
          ...queuedStep,
          id: String((targetStep as any).id || ''),
        },
      });

      broadcastGame(io, game, gameId);
      return true;
      }
    }

    const parsedBattlefieldAbilityTargeting = parseAbilityTargeting(resolvedAbilityText);
    if (parsedBattlefieldAbilityTargeting) {
      const battlefield = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
      const targetManaValueLimit = parseBattlefieldTargetManaValueLimit(resolvedAbilityText);
      const validTargets = battlefield
        .filter((target: any) => {
          if (!target?.id || !target?.card) {
            return false;
          }

          if (!permanentMeetsManaValueLimit(target, targetManaValueLimit)) {
            return false;
          }

          const typeLine = String(target.card?.type_line || '').toLowerCase();
          if (parsedBattlefieldAbilityTargeting.targetType === 'creature' && !typeLine.includes('creature')) {
            return false;
          }

          if (parsedBattlefieldAbilityTargeting.controllerOnly && String(target.controller || '') !== String(pid)) {
            return false;
          }

          if (parsedBattlefieldAbilityTargeting.opponentOnly && String(target.controller || '') === String(pid)) {
            return false;
          }

          if (parsedBattlefieldAbilityTargeting.excludeSource && String(target.id || '') === String(permanentId)) {
            return false;
          }

          // Mystifying Maze / similar: "target attacking creature …"
          if (parsedBattlefieldAbilityTargeting.attackingOnly && !isPermanentCurrentlyAttacking(target)) {
            return false;
          }

          return canPermanentBeTargetedByPlayer(target as any, game.state as any, pid as any);
        })
        .map((target: any) => ({
          id: String(target.id),
          label: target.card?.name || 'Permanent',
          description: target.card?.type_line || 'Permanent',
          imageUrl: target.card?.image_uris?.small || target.card?.image_uris?.normal,
          type: 'permanent',
          controller: target.controller,
          tapped: target.tapped === true,
          typeLine: target.card?.type_line,
          oracleText: target.card?.oracle_text,
          cmc: Number(target.card?.cmc ?? 0),
          isToken: target.isToken === true,
          isOpponent: String(target.controller || '') !== String(pid),
        }));

      if (validTargets.length === 0) {
        socket.emit('error', {
          code: 'NO_VALID_TARGETS',
          message: `${cardName}'s ability has no legal ${parsedBattlefieldAbilityTargeting.description} targets.`,
        });
        return true;
      }

      const queuedStep = {
        type: ResolutionStepType.TARGET_SELECTION,
        playerId: pid as PlayerID,
        sourceId: permanentId,
        sourceName: cardName,
        sourceImage: (permanent as any).card?.image_uris?.small || (permanent as any).card?.image_uris?.normal,
        description: `Choose ${parsedBattlefieldAbilityTargeting.description} for ${cardName}`,
        mandatory: true,
        validTargets,
        targetTypes: [parsedBattlefieldAbilityTargeting.targetType],
        minTargets: 1,
        maxTargets: 1,
        targetDescription: parsedBattlefieldAbilityTargeting.description,
        battlefieldAbilityTargetSelection: true,
        permanentId,
        abilityId,
        cardName,
        abilityText: resolvedAbilityText,
        activatedAbilityText: activatedAbilityTextForStack,
        tappedPermanentsForCost,
        ...(requiresSelfExert ? { requiresSelfExertForCost: true } : null),
        ...deferredCostStepFields,
      };
      const targetStep = addTargetStepWithChooser(gameId, game, String(pid), {
        chosenByOpponent: opponentChoosesAllTargets(resolvedAbilityText),
        restrictToChooserControlled: chooserControlsTargets(resolvedAbilityText),
      }, undefined, queuedStep);

      if (typeof game.bumpSeq === 'function') {
        game.bumpSeq();
      }

      persistQueuedBattlefieldAbilityStepActivation({
        gameId,
        game,
        playerId: String(pid),
        permanentId: String(permanentId),
        abilityId: String(abilityId),
        cardName,
        abilityText: resolvedAbilityText,
        activatedAbilityText: activatedAbilityTextForStack,
        tappedPermanents: tappedPermanentsForCost,
        queuedStep: {
          ...queuedStep,
          id: String((targetStep as any).id || ''),
        },
      });

      broadcastGame(io, game, gameId);
      return true;
    }

    if (isBoastAbility) {
      (permanent as any).activatedThisTurn = true;
    }
    
    if (tutorInfo.isTutor) {
      // This is a tutor effect - handle library search
      const filter = parseSearchCriteria(tutorInfo.searchCriteria || "");

      // "Pay N life" is part of the cost (CR 119.4): nothing is sacrificed, removed or paid unless the life can be paid.
      const tutorLifeShortfall = lifePaymentShortfall(game, String(pid), pendingLifePaymentForCost);
      if (tutorLifeShortfall) {
        socket.emit('error', { code: 'INSUFFICIENT_LIFE', message: `Cannot activate ${cardName}: ${tutorLifeShortfall}` });
        return true;
      }
      if (!payDeferredSelfSourceCostNow()) return true;
      const tutorEnergyPaidForCost = payCommittedActivationEnergy(game.state, String(pid), mut.pendingEnergyPaymentForCost);
      mut.pendingEnergyPaymentForCost = 0;
      // "Remove X theft counters from this enchantment: Search your library ..." pays its counters before the ability is on the stack.
      const tutorRemovedCounters = await applyDeferredCounterRemovals(game, gameId, String(permanentId), permanent, pendingCounterRemovals);
      removedCountersForCost.push(...tutorRemovedCounters);
      const tutorLifePaidForCost = applyDeferredLifePayment(game, gameId, String(pid), pendingLifePaymentForCost, false);
      pendingLifePaymentForCost = 0;
      // Put the ability on the stack first
      const stackItem = {
        id: `ability_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        type: 'ability' as const,
        controller: pid,
        source: permanentId,
        sourceName: cardName,
        description: resolvedAbilityText,
        activatedAbilityText: activatedAbilityTextForStack,
        abilityType: 'tutor',
        // CR 602.2 / 608.2: the search happens when the ability resolves (stackResolveDeferredTutorSearch).
        searchOnResolution: true,
        ...(autoSelectedPlayerTargetIds?.length ? { targets: autoSelectedPlayerTargetIds } : {}),
        searchParams: {
          filter,
          searchCriteria: tutorInfo.searchCriteria,
          maxSelections: tutorInfo.maxSelections || 1,
          destination: tutorInfo.destination || 'hand',
          entersTapped: tutorInfo.entersTapped,
          splitDestination: tutorInfo.splitDestination,
          toBattlefield: tutorInfo.toBattlefield,
          toHand: tutorInfo.toHand,
        },
      } as any;
      
      game.state.stack = game.state.stack || [];
      game.state.stack.push(stackItem);
      notifySpellOrAbilityPutOnStack(game as any, stackItem.id);
      
      if (typeof game.bumpSeq === "function") {
        game.bumpSeq();
      }
      
      appendEvent(gameId, (game as any).seq ?? 0, "activateTutorAbility", { 
        playerId: pid, 
        permanentId, 
        abilityId,
        cardName,
        stackId: stackItem.id,
        searchOnResolution: true,
        ...(tutorRemovedCounters.length > 0 ? { removedCountersForCost: tutorRemovedCounters } : null),
        ...(tutorLifePaidForCost > 0 ? { lifePaidForCost: tutorLifePaidForCost } : null),
        ...(tutorEnergyPaidForCost > 0 ? { energyPaidForCost: tutorEnergyPaidForCost } : null),
      });
      
      
      io.to(gameId).emit("chat", {
        id: `m_${Date.now()}`,
        gameId,
        from: "system",
        message: `⚡ ${getPlayerName(game, pid)} activated ${cardName}'s ability. Ability on the stack.`,
        ts: Date.now(),
      });
      
      broadcastGame(io, game, gameId);
      return true; // Early return - the library search is queued when the ability resolves
    }
    
    if (!payDeferredSelfSourceCostNow()) return true;
    // Not a tutor - put the ability on the stack normally
    if (isPowerUpActivation && powerUpAbilityIndex >= 0) {
      markPowerUpAbilityUsed(permanent, powerUpAbilityIndex);
    }

    const stackItem = {
      id: `ability_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      type: 'ability' as const,
      controller: pid,
      source: permanentId,
      sourceName: cardName,
      description: resolvedAbilityText,
      activatedAbilityText: activatedAbilityTextForStack,
      xValue: selectedXValue,
      activatedAbilityIndex: selectedAbilityIndex,
      ...(removedCountersForCost.length > 0 ? { removedCountersForCost } : null),
      ...(selfSourceLastKnown ? { sourceLastKnown: selfSourceLastKnown } : null),
      ...(selfSourceLastKnown && sacrificedPermanentsForCost.includes(String(permanentId)) ? { lastSacrificedPermanents: [selfSourceLastKnown] } : null),
      ...(attachedSacrificeSnapshot ? { lastSacrificedPermanents: [attachedSacrificeSnapshot] } : null),
      ...(sacrificeSelfRemovalTargetId
        ? { targets: [sacrificeSelfRemovalTargetId] }
        : autoSelectedPlayerTargetIds?.length
          ? { targets: autoSelectedPlayerTargetIds }
          : {}),
      ...(isOnceDuringEachOfYourTurnActivatedEffect(oncePerTurnActivatedEffect) || abilityTextIsOnceEachTurn(oncePerTurnActivatedEffect)
        ? { oncePerTurnActivated: true }
        : null),
      ...(isExhaustActivation ? { exhaustAbility: true } : null),
    } as any;
    
    game.state.stack = game.state.stack || [];
    if (abilityTextIsOnceEachTurn(oncePerTurnActivatedEffect) || isOnceDuringEachOfYourTurnActivatedEffect(oncePerTurnActivatedEffect)) {
      stampEquipOnceEachTurnOnStackItem(stackItem, permanent, selectedAbilityIndex, true);
    }
    game.state.stack.push(stackItem);
    persistedStackItemId = String(stackItem.id || '').trim() || undefined;
    if (isExhaustActivation) {
      markExhaustAbilityActivated(game.state, permanentId, selectedAbilityIndex);
    }

    try {
      const triggeredAbilities = triggerAbilityActivatedTriggers(game as any, {
        activatedBy: pid as any,
        sourcePermanentId: permanentId as any,
        isManaAbility: false,
        abilityText: activatedAbilityTextForStack,
        stackItemId: stackItem.id,
        isExhaustAbility: isExhaustActivation,
      });
      persistAbilityActivatedTriggerPushes(gameId, game, triggeredAbilities);
    } catch {}
    
    io.to(gameId).emit("chat", {
      id: `m_${Date.now()}`,
      gameId,
      from: "system",
      message: `⚡ ${getPlayerName(game, pid)} activated ${cardName}'s ability: ${resolvedAbilityText}`,
      ts: Date.now(),
    });
  mut.pendingLifePaymentForCost = pendingLifePaymentForCost;
  mut.persistedStackItemId = persistedStackItemId;
  return false;
}
