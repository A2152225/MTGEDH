/**
 * Extracted from interactionActivateGenericNonMana.ts (file-size split, no behavior change).
 *
 * Queues the TARGET_SELECTION prompt for a generic non-mana activated ability:
 * parsed non-graveyard target requirements (any target, subtypes, multi-target lists, players,
 * attach pairs) and parsed battlefield ability targeting (Mystifying Maze style).
 */

import type { PlayerID } from "../../../../shared/src/index.js";
import { ResolutionStepType } from "../../state/resolution/index.js";
import {
  canPermanentBeTargetedByPlayer,
  parseAbilityTargeting,
} from "../../rules-engine/targeting.js";
import { isPermanentCurrentlyAttacking } from "../../state/modules/triggeredAbilityBattlefieldTargetMatch.js";
import { broadcastGame } from "../util";
import { persistQueuedBattlefieldAbilityStepActivation } from "./interactionActivationEventPersistence.js";
import { parseBattlefieldTargetManaValueLimit, permanentMeetsManaValueLimit, withBattlefieldTargetManaValueLimit } from "./activationBattlefieldTargetManaValue.js";
import { buildActivatedAbilityValidTargets } from "../resolutionActivatedAbilityTargetingUtils.js";
import { buildDependentPlayerObjectTargets, parseDependentPlayerObjectTarget } from "./activatedDependentPlayerTargets.js";
import { addTargetStepWithChooser, chooserControlsTargets, opponentChoosesAllTargets } from "../opponentChosenTargets.js";
import { buildAttachTargetClauses, withAttachTargetFollowup } from "./activationAttachTargetClauses.js";
import { permanentMatchesAdjectiveCreatureTarget } from "./activatedAdjectiveCreatureTargets.js";

export function queueGenericNonManaActivationTargetPrompts(args: {
  io: any;
  socket: any;
  game: any;
  gameId: string;
  pid: any;
  permanentId: any;
  abilityId: any;
  permanent: any;
  cardName: string;
  resolvedAbilityText: string;
  activatedAbilityTextForStack: any;
  tappedPermanentsForCost: any;
  requiresSelfExert: any;
  requiresTap: any;
  deferredCostStepFields: any;
  parsedGraveyardTargetReqs: any;
  hasParsedGraveyardTargets: boolean;
  parsedTargetTypes: string[];
  parsedTargetTypesArePlayersOnly: boolean;
  adjectiveCreatureTarget: any;
  autoSelectedPlayerTargetIds: string[] | undefined;
}): { handled: boolean; autoSelectedPlayerTargetIds: string[] | undefined } {
  const {
    io, socket, game, gameId, pid, permanentId, abilityId, permanent, cardName,
    resolvedAbilityText, activatedAbilityTextForStack, tappedPermanentsForCost,
    requiresSelfExert, requiresTap, deferredCostStepFields, parsedGraveyardTargetReqs,
    hasParsedGraveyardTargets, parsedTargetTypes, parsedTargetTypesArePlayersOnly,
    adjectiveCreatureTarget,
  } = args;
  let autoSelectedPlayerTargetIds = args.autoSelectedPlayerTargetIds;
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
          return permanentMatchesAdjectiveCreatureTarget(perm, adjectiveCreatureTarget, board, game.state);
        });
      }
      if (dependentPlayerTarget) uniqueTargets = buildDependentPlayerObjectTargets(game, String(pid), dependentPlayerTarget);
      // "Attach target A to target B": two targets, chosen one after the other (CR 115.1).
      const attachClauses = dependentPlayerTarget ? null : buildAttachTargetClauses(game, String(pid), resolvedAbilityText);
      if (attachClauses) uniqueTargets = attachClauses[1].validTargets.length > 0 || attachClauses[1].damage?.optional ? attachClauses[0].validTargets : [];

      if (uniqueTargets.length < parsedGraveyardTargetReqs.minTargets) {
        socket.emit('error', {
          code: 'NO_VALID_TARGETS',
          message: `${cardName}'s ability requires at least ${parsedGraveyardTargetReqs.minTargets} target(s) but only ${uniqueTargets.length} are available.`,
        });
        return { handled: true, autoSelectedPlayerTargetIds };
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
      return { handled: true, autoSelectedPlayerTargetIds };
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
        return { handled: true, autoSelectedPlayerTargetIds };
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
      return { handled: true, autoSelectedPlayerTargetIds };
    }
  return { handled: false, autoSelectedPlayerTargetIds };
}
