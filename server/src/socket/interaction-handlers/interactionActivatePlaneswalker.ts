/**
 * Origin parent: server/src/socket/interaction.ts
 *
 * Cluster moved: activateBattlefieldAbility planeswalker loyalty abilities
 * (pw-ability-N).
 *
 * Public entry symbols: tryHandleActivatePlaneswalker.
 */

import { subtypeCreatureTargetReqs } from './loyaltySubtypeCreatureTargets.js';
import { getGraveyardManaValueXBounds } from "../../state/modules/spellXCastUtils.js";
import type { PlayerID } from "../../../../shared/src/index.js";
import { appendEvent } from "../../db";
import { parseTargetRequirements } from "../../rules-engine/targeting.js";
import { adjectiveCreatureTargetReqs, parseAdjectiveCreatureTarget } from "./activatedAdjectiveCreatureTargets.js";
import { buildActivatedAbilityValidTargets } from "../resolutionActivatedAbilityTargetingUtils.js";
import { getLoyaltyActivationLimit } from "../../state/modules/triggered-abilities";
import { triggerAbilityActivatedTriggers } from "../../state/modules/triggers/ability-activated.js";
import { ResolutionQueueManager, ResolutionStepType } from "../../state/resolution/index.js";
import { debug } from "../../utils/debug.js";
import { permanentActivatedAbilitiesLockedByAttachment } from "../../state/modules/staticActivationLockFromAttachments.js";
import { appendGrantedLoyaltyAbilityLines } from "../../../../shared/src/planeswalkerGrantedLoyaltyAbilities.js";
import { broadcastGame, getPlayerName } from "../util";
import type { ActivateBattlefieldAbilityContext } from "./interactionActivateBattlefieldAbilityContext.js";

export async function tryHandleActivatePlaneswalker(
  ctx: ActivateBattlefieldAbilityContext,
  persistAbilityActivatedTriggerPushes: (gameId: string, game: any, triggeredAbilities: any[]) => void,
): Promise<boolean> {
  const {
    io,
    socket,
    game,
    gameId,
    pid,
    permanentId,
    abilityId,
    permanent,
    card,
    cardName,
    oracleText,
  } = ctx;

  // Handle planeswalker loyalty abilities (pw-ability-N or generic <card>-ability-N when the selected ability is a loyalty line)
  const pwMatchId = abilityId.match(/^pw-ability-(\d+)$/i);
  const isGenericPlaneswalkerLoyalty = !pwMatchId
    && ctx.isGenericActivatedAbilityId
    && /\bplaneswalker\b/i.test(String(ctx.typeLine || card?.type_line || ''))
    && /^\[?[+−–—-]?(?:\d+|[Xx])\]?:\s*/.test(String(ctx.scopedAbilityFullText || '').trim());
  const genericAbilityIdxMatch = isGenericPlaneswalkerLoyalty ? abilityId.match(/-ability-(\d+)$/i) : null;
  if (pwMatchId || genericAbilityIdxMatch) {
    // Parse ability index
    const abilityIndex = parseInt((pwMatchId || genericAbilityIdxMatch)![1], 10);
    const pwLock = permanentActivatedAbilitiesLockedByAttachment(permanent, game.state, false);
    if (pwLock.locked) {
      socket.emit("error", { code: "CANNOT_ACTIVATE_LOCKED", message: `${cardName}'s activated abilities can't be activated${pwLock.sourceName ? ` (${pwLock.sourceName})` : ''}.`, sourceName: pwLock.sourceName });
      return true;
    }
    
    // Loyalty lines are "+1:" or "[+1]:", including −X. Minuses may be hyphen, en dash, em dash, or Unicode minus.
    const pwAbilityPattern = /^\[?([+−–—-]?(?:\d+|[Xx]))\]?:\s*(.+)/gm;
    const abilities: { loyaltyCost: number; text: string; isVariableLoyalty: boolean; isMinusX: boolean }[] = [];
    let pwMatch;
    // Printed lines first, then "Planeswalkers you control have \"[N]: ...\"" grants.
    const pwOracleText = appendGrantedLoyaltyAbilityLines(oracleText, (game.state as any)?.battlefield, permanent as any);
    while ((pwMatch = pwAbilityPattern.exec(pwOracleText)) !== null) {
      const costStr = pwMatch[1].replace(/[−–—]/g, '-');
      const isVariableLoyalty = /x/i.test(costStr);
      const isMinusX = isVariableLoyalty && costStr.startsWith('-');
      const cost = isVariableLoyalty ? 0 : parseInt(costStr, 10);
      abilities.push({ loyaltyCost: cost, text: pwMatch[2].trim(), isVariableLoyalty, isMinusX });
    }
    
    if (abilityIndex < 0 || abilityIndex >= abilities.length) {
      socket.emit("error", {
        code: "INVALID_ABILITY",
        message: `Ability index ${abilityIndex} not found on ${cardName}`,
      });
      return true;
    }
    
    const ability = abilities[abilityIndex];
    
    // Check if this ability requires targets
    let targetReqs = parseTargetRequirements(ability.text, {
      gameState: game.state,
      controllerId: String(pid),
      sourceName: cardName,
      sourcePermanent: permanent,
    });
    // "deals N damage divided as you choose among one or two / one, two, or three targets" names untyped
    // targets the main parser does not see; use the divided-any-target fallback the generic activated path uses.
    const dividedTarget = targetReqs.needsTargets ? null : parseAdjectiveCreatureTarget(ability.text);
    if (dividedTarget?.dividedAnyTargets) targetReqs = { ...targetReqs, ...adjectiveCreatureTargetReqs(dividedTarget) };
    const subtypeTarget = subtypeCreatureTargetReqs(ability.text, targetReqs);
    if (subtypeTarget) targetReqs = { ...targetReqs, ...subtypeTarget } as typeof targetReqs;
    
    // Get current loyalty (needed for validation)
    const currentLoyalty = (permanent as any).counters?.loyalty || (permanent as any).loyalty || 0;
    const loyaltyCost = ability.loyaltyCost;
    const loyaltyActivatedAbilityText = ability.isVariableLoyalty
      ? `${ability.isMinusX ? '-' : '+'}X: ${ability.text}`
      : `${loyaltyCost >= 0 ? '+' : ''}${loyaltyCost}: ${ability.text}`;

    if (ability.isVariableLoyalty) {
      const activationsThisTurnX = (permanent as any).loyaltyActivationsThisTurn || 0;
      const maxActivationsX = getLoyaltyActivationLimit(game.state, pid);
      if (activationsThisTurnX >= maxActivationsX) {
        socket.emit("error", {
          code: "LOYALTY_ALREADY_USED",
          message: `${cardName} has already activated a loyalty ability this turn`,
        });
        return true;
      }
      const maxLoyaltyX = Math.max(0, currentLoyalty);
      const gyXBounds = getGraveyardManaValueXBounds(game, String(pid), ability.text, 0, maxLoyaltyX);
      ResolutionQueueManager.addStep(gameId, {
        type: ResolutionStepType.X_VALUE_SELECTION,
        playerId: pid as PlayerID,
        description: `Choose X for ${cardName}'s [${ability.isMinusX ? '-' : '+'}X] ability`,
        mandatory: true,
        sourceId: permanentId,
        sourceName: cardName,
        sourceImage: (permanent as any).card?.image_uris?.small || (permanent as any).card?.image_uris?.normal,
        minValue: gyXBounds ? gyXBounds.min : 0,
        maxValue: gyXBounds ? gyXBounds.max : maxLoyaltyX,
        planeswalkerLoyaltyX: true,
        planeswalkerAbility: {
          abilityIndex,
          abilityText: ability.text,
          isMinusX: ability.isMinusX === true,
          currentLoyalty,
        },
      } as any);
      debug(2, `[planeswalker] Queued X_VALUE_SELECTION for ${cardName} −X / +X ability`);
      broadcastGame(io, game, gameId);
      return true;
    }
    
    // Check if we can pay the cost BEFORE prompting for targets
    // For minus abilities, check we have enough loyalty
    if (loyaltyCost < 0 && currentLoyalty + loyaltyCost < 0) {
      socket.emit("error", {
        code: "INSUFFICIENT_LOYALTY",
        message: `${cardName} has ${currentLoyalty} loyalty, need at least ${Math.abs(loyaltyCost)} to activate this ability`,
      });
      return true;
    }
    
    // Check if planeswalker has already activated maximum abilities this turn
    // (Rule 606.3: Only one loyalty ability per turn per planeswalker, unless modified)
    // Chain Veil and Oath of Teferi allow 2 activations per turn
    // IMPORTANT: Increment the counter BEFORE checking to prevent race conditions
    // where clicking twice fast could activate the ability twice
    const activationsThisTurn = (permanent as any).loyaltyActivationsThisTurn || 0;
    const maxActivations = getLoyaltyActivationLimit(game.state, pid);
    
    if (activationsThisTurn >= maxActivations) {
      const extraText = maxActivations > 1 ? ` (max ${maxActivations} with effects)` : '';
      socket.emit("error", {
        code: "LOYALTY_ALREADY_USED",
        message: `${cardName} has already activated ${maxActivations} loyalty ability${maxActivations > 1 ? 'ies' : ''} this turn${extraText}`,
      });
      return true;
    }
    
    // Increment the activation counter immediately to prevent double-activation
    (permanent as any).loyaltyActivationsThisTurn = activationsThisTurn + 1;
    
    // If this ability requires targets, prompt for target selection
    if (targetReqs.needsTargets) {
      // Shared activated-ability target builder: honors "you control" / "an opponent controls"
      // scope and type filters; "another target" excludes this planeswalker (Jace, Multiverse Architect -3).
      const uniqueTargets = buildActivatedAbilityValidTargets(game, String(pid), targetReqs, { sourcePermanentId: String(permanentId), abilityText: ability.text })
        .map((target) => ({ ...target, kind: target.type }));
      
      // ========================================================================
      // Handle "up to X" abilities with no valid targets
      // If minTargets is 0 (e.g., "up to one target creature") and there are no
      // valid targets, proceed with the ability without target selection.
      // This prevents the game from hanging when abilities like Ajani Steadfast's
      // +1 are activated with no creatures on the battlefield.
      // ========================================================================
      if (uniqueTargets.length === 0 && targetReqs.minTargets === 0) {
        debug(2, `[planeswalker] ${cardName} ability has no valid targets but minTargets=0, proceeding without targets`);
        // Fall through to execute the ability without targets
      } else if (uniqueTargets.length < targetReqs.minTargets) {
        // Not enough valid targets and targeting is mandatory
        socket.emit("error", {
          code: "NO_VALID_TARGETS",
          message: `${cardName}'s ability requires at least ${targetReqs.minTargets} target(s) but only ${uniqueTargets.length} are available.`,
        });
        return true;
      } else {
        // Use Resolution Queue for target selection (unified system)
        // This replaces the legacy pendingPlaneswalkerAbility pattern
        ResolutionQueueManager.addStep(gameId, {
          type: ResolutionStepType.TARGET_SELECTION,
          playerId: pid as PlayerID,
          description: `Choose ${targetReqs.targetDescription} for ${cardName}`,
          mandatory: targetReqs.minTargets > 0,
          sourceId: permanentId,
          sourceName: cardName,
          sourceImage: (permanent as any).card?.image_uris?.small || (permanent as any).card?.image_uris?.normal,
          validTargets: uniqueTargets.map(t => ({
            id: t.id,
            name: t.name,
            type: t.kind === 'player' ? 'player' : (t.kind === 'graveyard_card' ? 'graveyard_card' : 'permanent'),
            controller: t.controller,
            imageUrl: t.imageUrl,
            life: (t as any).life,
            isOpponent: t.isOpponent,
          })),
          targetTypes: targetReqs.targetTypes,
          minTargets: targetReqs.minTargets,
          maxTargets: targetReqs.maxTargets,
          targetDescription: targetReqs.targetDescription,
          // Store planeswalker-specific data for response handler
          planeswalkerAbility: {
            abilityIndex,
            abilityText: ability.text,
            loyaltyCost,
            currentLoyalty,
          },
        });
        
        debug(2, `[planeswalker] Added TARGET_SELECTION step for ${cardName} ability: ${targetReqs.targetDescription}`);
        return true; // Wait for target selection via resolution queue
      }
    }
    
    // Apply loyalty cost and update counters
    const newLoyalty = currentLoyalty + loyaltyCost;
    (permanent as any).counters = (permanent as any).counters || {};
    (permanent as any).counters.loyalty = newLoyalty;
    (permanent as any).loyalty = newLoyalty; // Also update top-level loyalty for client display
    // Note: loyaltyActivationsThisTurn already incremented earlier to prevent race conditions
    
    // Put the loyalty ability on the stack
    const stackItem = {
      id: `ability_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      type: 'ability' as const,
      controller: pid,
      source: permanentId,
      sourceName: cardName,
      description: ability.text,
      activatedAbilityText: loyaltyActivatedAbilityText,
      planeswalker: {
        oracleId: (permanent as any)?.card?.oracle_id,
        abilityIndex,
        loyaltyCost,
      },
    } as any;
    
    game.state.stack = game.state.stack || [];
    game.state.stack.push(stackItem);
    try {
      const triggeredAbilities = triggerAbilityActivatedTriggers(game as any, {
        activatedBy: pid as any,
        sourcePermanentId: permanentId as any,
        isManaAbility: false,
        abilityText: ability.text,
        stackItemId: stackItem.id,
      });
      persistAbilityActivatedTriggerPushes(gameId, game, triggeredAbilities);
    } catch {}
    
    if (typeof game.bumpSeq === "function") {
      game.bumpSeq();
    }
    
    appendEvent(gameId, (game as any).seq ?? 0, "activatePlaneswalkerAbility", { 
      playerId: pid, 
      permanentId, 
      abilityIndex, 
      loyaltyCost,
      newLoyalty,
      abilityText: ability.text,
      activatedAbilityText: loyaltyActivatedAbilityText,
    });
    
    const costSign = loyaltyCost >= 0 ? "+" : "";
    io.to(gameId).emit("chat", {
      id: `m_${Date.now()}`,
      gameId,
      from: "system",
      message: `⚡ ${getPlayerName(game, pid)} activated ${cardName}'s [${costSign}${loyaltyCost}] ability. (Loyalty: ${currentLoyalty} → ${newLoyalty})`,
      ts: Date.now(),
    });
    
    broadcastGame(io, game, gameId);
    return true;
  }
  

  return false;
}
