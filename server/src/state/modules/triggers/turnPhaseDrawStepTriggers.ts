/**
 * turnPhaseDrawStepTriggers.ts
 * Origin parent: server/src/state/modules/triggers/turn-phases.ts
 * Cluster moved: draw-step trigger detection and collection (additional-draw-only
 *   filtering, detectDrawStepTriggers, getDrawStepTriggers).
 * Public: DrawStepTrigger, isAdditionalDrawOnlyEffect, isAdditionalDrawOnlyDrawStepOracle,
 *   collectAdditionalDrawOnlyDrawStepTriggers, detectDrawStepTriggers, getDrawStepTriggers.
 * turn-phases.ts re-exports these so existing importers are unchanged.
 */

import type { GameContext } from "../../context.js";
import { withCommandZoneTriggerSources } from "../commandZoneAbilitySources.js";
import { timingTriggerEffect } from "./timing-effect-extraction.js";
import { isInterveningIfSatisfied } from "./intervening-if.js";
import {
  inferDrawStepWhoseTurn,
  shouldQueuePhaseTriggerForActivePlayer,
} from "./phaseWhoseTurn.js";
import { collectMatchingParsedEventLines, parsedEffectDuplicates, sameTriggerSource } from "./triggerConditionFamilyMatch.js";
import { dropTriggersFromAbilitylessSources, permanentHasTriggeredAbilities } from './triggeredAbilitySuppression.js';
import { findStaticSkipDrawStepSource } from '../../../../../rules-engine/src/phaseTransitionTriggers.js';
import { applyOptionalDrawStepSkipLifeGain } from '../optionalDrawStepSkip.js';

export interface DrawStepTrigger {
  permanentId: string;
  cardName: string;
  controllerId: string;
  description: string;
  effect?: string;
  mandatory: boolean;
}

/**
 * Detect draw step triggers from a card's oracle text
 * Pattern: "At the beginning of your draw step" or "At the beginning of each player's draw step"
 *
 * IMPORTANT: Do not put "draws additional card(s)" draw-step effects on the stack.
 * Cards like Font of Mythos / Howling Mine / Kami of the Crescent Moon are handled by
 * calculateAdditionalDraws in game-state-effects.ts (extra cards drawn as the turn-based
 * draw action). Real triggers such as Teferi's Puzzle Box still go on the stack.
 */
/**
 * True when a draw-step trigger's effect is only "draw N additional card(s)".
 * Those are applied via calculateAdditionalDraws (turn-based draw), not the stack.
 */
export function isAdditionalDrawOnlyEffect(effect: string): boolean {
  const text = String(effect || '').trim();
  if (!text) return false;
  // Entire remaining effect is only "… draws/draw N additional card(s)" (optional intervening-if).
  return /^(?:if\b.+?,\s*)?(?:that player\s+)?draws?\s+(?:(?:an?|\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+)?additional\s+cards?\.?$/i.test(
    text,
  );
}

/** True when oracle text is a draw-step additional-draw effect (Font of Mythos, Howling Mine, …). */
export function isAdditionalDrawOnlyDrawStepOracle(oracleText: string): boolean {
  const text = String(oracleText || '');
  if (!/at the beginning of (?:your|each(?: player's)?|each of your) draw steps?/i.test(text)) {
    return false;
  }
  const match = text.match(
    /at the beginning of (?:your|each(?: player's)?|each of your) draw steps?,?\s*([^.]+)/i,
  );
  return Boolean(match && isAdditionalDrawOnlyEffect(String(match[1] || '')));
}

/**
 * Collect additional-draw-only draw-step abilities for diagnostics.
 * Those effects stay off detectDrawStepTriggers (turn-based extra draws via
 * calculateAdditionalDraws) and are not a phase-skip DRAW stop.
 */
export function collectAdditionalDrawOnlyDrawStepTriggers(
  ctx: GameContext,
  activePlayerId: string,
): DrawStepTrigger[] {
  const triggers: DrawStepTrigger[] = [];
  const battlefield = withCommandZoneTriggerSources(ctx.state, ctx.state?.battlefield || []);

  for (const permanent of battlefield) {
    if (!permanent?.card) continue;
    const oracleText = String(permanent.card.oracle_text || '');
    if (!isAdditionalDrawOnlyDrawStepOracle(oracleText)) continue;

    const controllerId = String(permanent.controller || '');
    if (!shouldQueuePhaseTriggerForActivePlayer({
      whose: inferDrawStepWhoseTurn(oracleText),
      activePlayerId,
      controllerId,
      sourcePermanent: permanent,
      state: (ctx as any).state,
    })) {
      continue;
    }

    const match = oracleText.match(
      /at the beginning of (?:your|each(?: player's)?|each of your) draw steps?,?\s*([^.]+)/i,
    );
    const effect = String(match?.[1] || 'draw an additional card').trim();
    triggers.push({
      permanentId: String(permanent.id || ''),
      cardName: permanent.card.name || 'Unknown',
      controllerId,
      description: effect,
      effect,
      mandatory: true,
    });
  }

  return triggers;
}

export function detectDrawStepTriggers(card: any, permanent: any, gameState?: any): DrawStepTrigger[] {
  if (!permanentHasTriggeredAbilities(permanent, gameState, { event: 'step' })) return []; // Humility / Torpor Orb gate
  const triggers: DrawStepTrigger[] = [];
  const oracleText = (card?.oracle_text || "");
  const permanentId = permanent?.id || "";
  const controllerId = permanent?.controller || "";

  const lowerOracle = oracleText.toLowerCase();
  const hasExplicitDrawStepTrigger = /at the beginning of (?:your|each(?: player's)?|each opponent's|enchanted player's) draw step/i.test(oracleText);
  if (
    !hasExplicitDrawStepTrigger &&
    lowerOracle.includes('draw') &&
    (lowerOracle.includes('additional card') || lowerOracle.includes('an extra card'))
  ) {
    return triggers;
  }

  const eachOfYourDrawMatch = oracleText.match(/at the beginning of each of your draw steps,?\s*([^.]+)/i);
  if (eachOfYourDrawMatch) {
    const effect = timingTriggerEffect(oracleText, eachOfYourDrawMatch);
    if (!isAdditionalDrawOnlyEffect(effect)) {
      triggers.push({
        permanentId,
        cardName: card?.name || 'Unknown',
        controllerId,
        description: effect,
        effect,
        mandatory: true,
      });
    }
  }

  // "At the beginning of your draw step" - actual triggers (skip additional-draw-only)
  const yourDrawMatch = oracleText.match(/at the beginning of your draw step,?\s*([^.]+)/i);
  if (yourDrawMatch) {
    const effect = timingTriggerEffect(oracleText, yourDrawMatch);
    if (!isAdditionalDrawOnlyEffect(effect)) {
      triggers.push({
        permanentId,
        cardName: card?.name || "Unknown",
        controllerId,
        description: effect,
        effect: effect,
        mandatory: true,
      });
    }
  }

  // "At the beginning of each player's draw step" - actual triggers (skip additional-draw-only)
  const eachDrawMatch = oracleText.match(/at the beginning of each player's draw step,?\s*([^.]+)/i);
  if (eachDrawMatch) {
    const effect = timingTriggerEffect(oracleText, eachDrawMatch);
    if (!isAdditionalDrawOnlyEffect(effect)) {
      triggers.push({
        permanentId,
        cardName: card?.name || "Unknown",
        controllerId,
        description: effect,
        effect: effect,
        mandatory: true,
      });
    }
  }

  const opponentDrawMatch = oracleText.match(/at the beginning of each opponent's draw step,?\s*([^.]+)/i);
  if (opponentDrawMatch) {
    const effect = timingTriggerEffect(oracleText, opponentDrawMatch);
    if (!isAdditionalDrawOnlyEffect(effect)) {
      triggers.push({
        permanentId,
        cardName: card?.name || 'Unknown',
        controllerId,
        description: effect,
        effect,
        mandatory: !/\byou may\b/i.test(effect),
      });
    }
  }

  const enchantedPlayerDrawMatch = oracleText.match(
    /at the beginning of enchanted player's draw step,?\s*([^.]+)/i,
  );
  if (enchantedPlayerDrawMatch) {
    const effect = timingTriggerEffect(oracleText, enchantedPlayerDrawMatch);
    if (!isAdditionalDrawOnlyEffect(effect)) {
      triggers.push({
        permanentId,
        cardName: card?.name || 'Unknown',
        controllerId,
        description: effect,
        effect,
        mandatory: !/\byou may\b/i.test(effect),
      });
    }
  }

  return triggers;
}

/**
 * Get all draw step triggers for the active player's draw step
 */
export function getDrawStepTriggers(
  ctx: GameContext,
  activePlayerId: string
): DrawStepTrigger[] {
  const triggers: DrawStepTrigger[] = [];
  // A skipped draw step (Necropotence, Yawgmoth's Bargain) never begins, so its
  // "beginning of draw step" triggers never fire (rule 500.11).
  if (ctx.state && findStaticSkipDrawStepSource(ctx.state as any, activePlayerId)) {
    // Fasting-style optional skip: "If you do, you gain N life" (idempotent per turn).
    applyOptionalDrawStepSkipLifeGain(ctx, activePlayerId);
    return triggers;
  }
  const battlefield = withCommandZoneTriggerSources(ctx.state, ctx.state?.battlefield || []);
  
  for (const permanent of battlefield) {
    if (!permanent || !permanent.card) continue;
    
    const permTriggers = detectDrawStepTriggers(permanent.card, permanent, (ctx as any)?.state);
    
    for (const trigger of permTriggers) {
      // Intervening-if (Rule 603.4): if the condition is false at the time the trigger
      // would trigger, the ability does not trigger and should not be put on the stack.
      // If the condition is unrecognized, keep the trigger (conservative fallback).
      const interveningText = String(trigger.effect || trigger.description || '').trim();
      const lowerOracle = (permanent.card.oracle_text || '').toLowerCase();

      let synthetic = interveningText;
      if (!/^(?:when|whenever|at)\b/i.test(synthetic)) {
        if (lowerOracle.includes('each player') && lowerOracle.includes('draw step')) {
          synthetic = `At the beginning of each player's draw step, ${synthetic}`;
        } else {
          synthetic = `At the beginning of your draw step, ${synthetic}`;
        }
      }

      const needsThatPlayerRef = /\bthat player\b/i.test(synthetic) || /\btheir\b/i.test(synthetic);

      const ok = isInterveningIfSatisfied(
        ctx,
        trigger.controllerId || permanent.controller,
        synthetic,
        permanent,
        needsThatPlayerRef
          ? {
              thatPlayerId: activePlayerId,
              referencedPlayerId: activePlayerId,
              theirPlayerId: activePlayerId,
            }
          : undefined
      );
      if (ok === false) continue;

      if (!shouldQueuePhaseTriggerForActivePlayer({
        whose: inferDrawStepWhoseTurn(permanent.card.oracle_text || ''),
        activePlayerId,
        controllerId: String(trigger.controllerId || permanent.controller || ''),
        sourcePermanent: permanent,
        state: (ctx as any).state,
      })) {
        continue;
      }
      triggers.push(trigger);
    }

    for (const line of collectMatchingParsedEventLines({
      ctx,
      oracleText: String(permanent.card?.oracle_text || ''),
      event: 'beginning_of_draw_step',
      subjectPermanent: permanent,
      subjectControllerId: String(permanent.controller || ''),
      sourcePermanent: permanent,
      activePlayerId,
    })) {
      const normalized = line.effect.toLowerCase();
      // Additional-draw effects (Howling Mine, Immortal Sun) are applied by calculateAdditionalDraws.
      if (isAdditionalDrawOnlyEffect(line.effect)) continue;
      if (triggers.some((existing) => (
        sameTriggerSource(existing, permanent)
        && parsedEffectDuplicates([existing.effect, existing.description], line)
      ))) continue;
      triggers.push({
        permanentId: String(permanent.id || ''),
        cardName: String(permanent.card?.name || 'Unknown'),
        controllerId: String(permanent.controller || ''),
        description: line.effect,
        effect: line.effect,
        mandatory: !/\byou may\b/i.test(line.effect),
      });
    }
  }
  
  return dropTriggersFromAbilitylessSources(triggers, ctx.state, (t: any) => String(t?.permanentId || ''), { event: 'step' });
}
