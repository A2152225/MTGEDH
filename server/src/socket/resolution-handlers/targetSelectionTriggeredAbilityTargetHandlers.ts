/**
 * socket/resolution-handlers/targetSelectionTriggeredAbilityTargetHandlers.ts
 *
 * Origin parent: server/src/socket/resolution.ts (handleTargetSelectionResponse).
 * Cluster moved: the two "a trigger's targets were just chosen, now run the trigger" branches -
 * `targetedTriggeredAbility` (write the targets onto the stack item, persist
 * assignTriggeredAbilityTargets, then either take the inline "+1/+1 counters, then draw" shortcut or
 * hand the effect text to executeTriggerEffect) and `damageReceivedTrigger` (resolve the damage
 * trigger against the chosen target and cascade any damage-received triggers it causes).
 * Public entry symbols: handleTargetedTriggeredAbilityTargetSelection,
 * handleDamageReceivedTriggerTargetSelection.
 *
 * Both branches always returned, so each call site is `handler(...); return;`.
 *
 * Wired through resolutionHandlerDeps. Must not import resolution.ts.
 */

import type { Server } from "socket.io";
import type { PlayerID } from "../../../../shared/src/types.js";
import { appendEvent } from "../../db/index.js";
import { rememberChosenCreature } from "../../state/modules/triggers/round67GameTriggers.js";
import type { GameContext } from "../../state/context.js";
import { executeTriggerEffect } from "../../state/modules/stackExecuteTriggerEffectUtils.js";
import { resolveTriggerStackItemEffectText } from "../../state/modules/stackResolveTriggeredAbilityOrchestratorUtils.js";
import {
  dispatchDamageReceivedTrigger,
  processDamageReceivedTriggers,
  resolveDamageTrigger,
  type DamageTriggerInfo,
} from "../../state/modules/triggers/damage-received.js";
import { runSBA } from "../../state/modules/counters_tokens-handlers/countersTokensStateBasedActions.js";
import { drawCards as drawCardsFromZones } from "../../state/modules/zones.js";
import type {
  ResolutionStep,
  ResolutionStepResponse,
} from "../../state/resolution/index.js";
import { contextHasBlockingNonPaymentResolutionSteps } from "../../state/resolution/resolutionQueueGameIds.js";
import { ResolutionQueueManager } from "../../state/resolution/index.js";
import { debugWarn } from "../../utils/debug.js";
import { broadcastGame } from "../util.js";
import { maybeQueueDamageDivisionAfterTriggerTargets } from "./queueDamageDivisionAfterTriggerTargets.js";
import { resumeTargetedTriggeredAbilityAfterTargets } from "./resumeTargetedTriggeredAbilityAfterTargets.js";
import { reportHookFailure } from '../../../../shared/src/hookFailureReporter.js';

/** CR 704.3: after the ability finishes and before the next player gets priority. */
function runStateBasedActionsAfterFinishedAbility(ctx: any): void {
  if (!ctx || contextHasBlockingNonPaymentResolutionSteps(ctx)) return;
  if (typeof ctx.bumpSeq !== "function") ctx.bumpSeq = () => {};
  try {
    runSBA(ctx);
  } catch (err) {
    debugWarn(1, "[Resolution] Error running SBA after targeted ability:", err);
  }
}

function unresolvedBlockingStepIds(gameId: string, exceptStepId: string): Set<string> {
  const ids = new Set<string>();
  try {
    const queue: any = ResolutionQueueManager.getQueue(gameId);
    const steps = [queue?.activeStep, ...(Array.isArray(queue?.steps) ? queue.steps : [])];
    for (const s of steps) {
      if (!s || s.completed === true || s.resolved === true || s.status === 'completed' || s.status === 'cancelled' || s.status === 'timed_out') continue;
      if (String(s.type || '') === 'mana_payment_choice') continue;
      const id = String(s.id || '');
      if (id && id !== exceptStepId) ids.add(id);
    }
  } catch (err) { reportHookFailure('resolution.queueScan', err, { source: 'targetSelectionTriggeredAbilityTargetHandlers' }); }
  return ids;
}

/**
 * CR 704.3 between abilities: the answered trigger has finished unless its own effect queued a new
 * choice. Unrelated choices already pending elsewhere in the game must not suppress SBA, or the next
 * identical trigger (Warstorm Surge, issue #78) is offered a dead creature or a player who has lost.
 */
function runStateBasedActionsUnlessEffectQueuedChoice(ctx: any, gameId: string, stepId: string, before: Set<string>): void {
  const after = unresolvedBlockingStepIds(gameId, stepId);
  for (const id of after) if (!before.has(id)) return;
  if (typeof ctx.bumpSeq !== "function") ctx.bumpSeq = () => {};
  try {
    runSBA(ctx);
  } catch (err) {
    debugWarn(1, "[Resolution] Error running SBA after targeted trigger:", err);
  }
}

/** Targets chosen for a triggered ability waiting on the stack. */
export function handleTargetedTriggeredAbilityTargetSelection(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): void {
  const pid = response.playerId;
  const selections = response.selections as string[];
  const stepAny = step as any;

  const triggerTargets = selections.map((value: any) => String(value)).filter(Boolean);
  const triggerStackItemIdForMerge = String(stepAny?.triggerStackItemId || stepAny?.triggerItem?.id || '').trim();
  const triggerSourcePermanentId = String(step.sourceId || stepAny?.triggerItem?.sourceId || stepAny?.triggerItem?.source || '').trim();
  const isSameTriggeredAbilityTargetStep = (candidate: any): boolean => {
    if (!candidate || candidate === step) return false;
    if (String(candidate.id || '') === String((step as any).id || '')) return false;
    if (candidate.completed === true || candidate.resolved === true) return false;
    if (String(candidate.status || '') === 'completed' || String(candidate.status || '') === 'cancelled') return false;
    if (String(candidate.type || '') !== 'target_selection') return false;
    if (candidate.targetedTriggeredAbility !== true) return false;
    const candidateStackId = String(candidate.triggerStackItemId || candidate.triggerItem?.id || '').trim();
    if (triggerStackItemIdForMerge && candidateStackId && candidateStackId === triggerStackItemIdForMerge) return true;
    if (!triggerSourcePermanentId) return false;
    return String(candidate.sourceId || candidate.triggerItem?.sourceId || candidate.triggerItem?.source || '').trim() === triggerSourcePermanentId;
  };
  const findTriggerStackItem = (): any => {
    const stack = Array.isArray(game.state?.stack) ? game.state.stack : [];
    if (triggerStackItemIdForMerge) {
      const byId = stack.find((item: any) => item && String(item.id || '') === triggerStackItemIdForMerge);
      if (byId) return byId;
    }
    if (!triggerSourcePermanentId) return undefined;
    return stack.find((item: any) => {
      if (!item || String(item.type || '') !== 'triggered_ability') return false;
      return String(item.sourceId || item.source || '').trim() === triggerSourcePermanentId;
    });
  };
  let pendingSameSourceTargetSteps = 0;
  try {
    const queue: any = ResolutionQueueManager.getQueue(gameId);
    const pending = [queue?.activeStep, ...(Array.isArray(queue?.steps) ? queue.steps : [])];
    pendingSameSourceTargetSteps = pending.filter(isSameTriggeredAbilityTargetStep).length;
  } catch {
    pendingSameSourceTargetSteps = 0;
  }
  if (pendingSameSourceTargetSteps > 0) {
    const stackItem = findTriggerStackItem();
    const prior = Array.isArray(stackItem?.targets)
      ? stackItem.targets.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    const merged = Array.from(new Set([...prior, ...triggerTargets]));
    if (stackItem) {
      stackItem.targets = merged;
      (stackItem as any).chosenObjectIds = merged;
    }
    try {
      const queue: any = ResolutionQueueManager.getQueue(gameId);
      const pending = [queue?.activeStep, ...(Array.isArray(queue?.steps) ? queue.steps : [])];
      for (const candidate of pending) {
        if (!isSameTriggeredAbilityTargetStep(candidate)) continue;
        if (candidate.triggerItem && typeof candidate.triggerItem === 'object') {
          candidate.triggerItem.targets = merged;
          candidate.triggerItem.chosenObjectIds = merged;
        }
        candidate.priorTriggerTargets = merged;
        const chosen = new Set(merged);
        const priorValid = Array.isArray(candidate.validTargets) ? candidate.validTargets : [];
        let nextValid = priorValid.filter((entry: any) => !chosen.has(String(entry?.id || '').trim()));
        if (candidate.differentPlayers === true || (candidate.triggerItem && /\b(?:controlled by )?different players\b/i.test(String(candidate.triggerItem.effect || candidate.triggerItem.description || '')))) {
          const battlefield = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
          const firstPermanent = battlefield.find((perm: any) => chosen.has(String(perm?.id || '').trim()));
          const firstController = String(firstPermanent?.controller || '').trim();
          if (firstController) {
            nextValid = nextValid.filter((entry: any) => {
              const permanent = battlefield.find((perm: any) => String(perm?.id || '').trim() === String(entry?.id || '').trim());
              return String(permanent?.controller || '').trim() !== firstController;
            });
          }
        }
        candidate.validTargets = nextValid;
      }
    } catch {
      // still persist on the stack item
    }
    if (typeof (game as any).bumpSeq === 'function') {
      (game as any).bumpSeq();
    }
    broadcastGame(io, game, gameId);
    return;
  }
  {
    const stackItem = findTriggerStackItem();
    const priorFromStack = Array.isArray(stackItem?.targets)
      ? stackItem.targets.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    const priorFromStep = Array.isArray(stepAny?.priorTriggerTargets)
      ? stepAny.priorTriggerTargets.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    const priorFromTriggerItem = Array.isArray(stepAny?.triggerItem?.targets)
      ? stepAny.triggerItem.targets.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    const prior = Array.from(new Set([...priorFromStack, ...priorFromStep, ...priorFromTriggerItem]));
    if (prior.length > 0) {
      triggerTargets.splice(0, triggerTargets.length, ...Array.from(new Set([...prior, ...triggerTargets])));
    }
  }
  if (triggerTargets.length === 1) {
    const sourcePermanentId = String(stepAny?.triggerItem?.permanentId || stepAny?.permanentId || '').trim();
    rememberChosenCreature(game.state, sourcePermanentId, triggerTargets[0]);
  }
  const sourceName = String(stepAny?.targetedTriggeredAbilitySourceName || step.sourceName || stepAny?.triggerItem?.sourceName || 'Triggered ability');
  const description = String(stepAny?.targetedTriggeredAbilityDescription || stepAny?.triggerItem?.description || '');
  const controller = String(stepAny?.targetedTriggeredAbilityController || stepAny?.triggerItem?.controller || pid);
  const triggerStackItemId = String(stepAny?.triggerStackItemId || stepAny?.triggerItem?.id || triggerStackItemIdForMerge || step.sourceId || '').trim();
  if (triggerStackItemId) {
    if (Array.isArray(game.state?.stack)) {
      const stackItem = game.state.stack.find((item: any) => item && String(item.id || '') === triggerStackItemId);
      if (stackItem) {
        stackItem.targets = triggerTargets;
      }
    }
    try {
      appendEvent(gameId, (game as any).seq ?? 0, 'assignTriggeredAbilityTargets', {
        triggerStackItemId,
        targets: triggerTargets,
        ...(String((step as any).id || '').trim()
          ? { resolvedStepId: String((step as any).id).trim() }
          : {}),
      });
    } catch (err) {
      debugWarn(1, '[Resolution] appendEvent(assignTriggeredAbilityTargets) failed:', err);
    }
  }
  const liveStackItem = triggerStackItemId && Array.isArray(game.state?.stack)
    ? game.state.stack.find((item: any) => item && String(item.id || '') === triggerStackItemId)
    : undefined;
  const triggerItem = {
    ...(stepAny.triggerItem || {}),
    // Sacrifice snapshots ("the sacrificed creature's power") live on the stack item, not on the queued step copy.
    ...(Array.isArray((liveStackItem as any)?.lastSacrificedPermanents) && !Array.isArray(stepAny?.triggerItem?.lastSacrificedPermanents)
      ? { lastSacrificedPermanents: (liveStackItem as any).lastSacrificedPermanents }
      : {}),
    sourceName,
    description,
    controller,
    targets: triggerTargets,
    triggerType: stepAny?.triggerItem?.triggerType || stepAny?.targetedTriggeredAbilityTriggerType,
  };
  if (maybeQueueDamageDivisionAfterTriggerTargets({
    game,
    gameId,
    playerId: String(pid),
    triggerItem,
    triggerStackItemId,
    sourceName,
    description,
    controller,
    sourceImage: stepAny?.sourceImage,
  })) {
    if (typeof (game as any).bumpSeq === 'function') {
      (game as any).bumpSeq();
    }
    broadcastGame(io, game, gameId);
    return;
  }

  resumeTargetedTriggeredAbilityAfterTargets({
    io,
    game,
    gameId,
    stepId: String((step as any).id || ''),
    triggerItem,
    triggerStackItemId,
    sourceName,
    description,
    controller,
  });
  return;

  const effectText = resolveTriggerStackItemEffectText(triggerItem, { state: game.state });
  const ctx = ((game as any).ctx || game) as any;
  const lowerDescription = description.toLowerCase();

  ctx.gameId = ctx.gameId || gameId;
  ctx.io = ctx.io || io;
  ctx.state = game.state;

  const counterThenDrawMatch = lowerDescription.match(
    /put (a|an|one|two|three|four|five|\d+) \+1\/\+1 counters? on (?:up to (?:one|two|three|four|five|\d+) )?target creatures?, then draw (?:a|1) card/
  );
  if (counterThenDrawMatch) {
    const amountRaw = String(counterThenDrawMatch[1] || '1').toLowerCase();
    const wordToNumber: Record<string, number> = {
      a: 1,
      an: 1,
      one: 1,
      two: 2,
      three: 3,
      four: 4,
      five: 5,
    };
    const parsedCounterCount = Number.parseInt(amountRaw, 10);
    const counterCount = wordToNumber[amountRaw] ?? (Number.isNaN(parsedCounterCount) ? 1 : parsedCounterCount);
    const battlefield = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];

    for (const targetId of triggerItem.targets) {
      const targetPermanent = battlefield.find((permanent: any) => String(permanent?.id || '') === String(targetId));
      if (!targetPermanent) continue;
      targetPermanent.counters = targetPermanent.counters || {};
      targetPermanent.counters['+1/+1'] = (targetPermanent.counters['+1/+1'] || 0) + counterCount;
    }

    if (typeof (game as any).drawCards === 'function') {
      (game as any).drawCards(controller, 1);
    } else {
      drawCardsFromZones(ctx, controller as PlayerID, 1);
    }

    runStateBasedActionsAfterFinishedAbility(ctx);
    broadcastGame(io, game, gameId);
    return;
  }

  const answeredStepId = String((step as any).id || '');
  const blockingBeforeEffect = unresolvedBlockingStepIds(gameId, answeredStepId);
  executeTriggerEffect(ctx as any, controller as PlayerID, sourceName, effectText, triggerItem);

  // The effect has just been applied with its chosen targets. If the trigger's stack item is still on the
  // stack (reflexive "when you do" triggers are pushed before their target is chosen), drop it now so
  // resolveTopOfStack does not apply the same effect a second time (double Surtland Flinger damage).
  if (triggerStackItemId && Array.isArray(game.state?.stack)) {
    const index = game.state.stack.findIndex((item: any) => item && String(item.id || '') === triggerStackItemId);
    if (index >= 0) game.state.stack.splice(index, 1);
  }

  runStateBasedActionsUnlessEffectQueuedChoice(ctx, gameId, answeredStepId, blockingBeforeEffect);
  if (typeof (game as any).bumpSeq === 'function') {
    (game as any).bumpSeq();
  }
  broadcastGame(io, game, gameId);
}

/** Target chosen for a damage-received trigger (Brash Taunter, Boros Reckoner, etc.). */
export function handleDamageReceivedTriggerTargetSelection(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): void {
  const selections = response.selections as string[];
  const stepAny = step as any;

  const damageTrigger = (stepAny?.damageTrigger || {}) as any;

  const triggerInfo: DamageTriggerInfo = {
    triggerId: String(damageTrigger.triggerId || step.id),
    sourceId: String(damageTrigger.sourceId || step.sourceId || ''),
    sourceName: String(damageTrigger.sourceName || step.sourceName || 'Damage Trigger'),
    controller: String(damageTrigger.controller || step.playerId || response.playerId || ''),
    damageAmount: Number(damageTrigger.damageAmount ?? (stepAny?.damageAmount ?? 0)),
    triggerType: 'dealt_damage',
    targetType: (String(damageTrigger.targetType || 'any') as any),
    targetRestriction: String(damageTrigger.targetRestriction || ''),
    effect: String(damageTrigger.effect || step.description || 'Deals damage'),
  };

  const targetId = String(selections[0] || '').trim();
  if (!targetId) {
    debugWarn(1, `[Resolution] damageReceivedTrigger missing selected target`);
    return;
  }

  const ctx: GameContext = {
    state: game.state,
    libraries: (game as any).libraries,
    bumpSeq: () => {
      if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
    },
    rng: (game as any).rng,
    gameId,
  } as any;

  const message = resolveDamageTrigger(ctx, triggerInfo, targetId);
  io.to(gameId).emit('chat', {
    id: `m_${Date.now()}`,
    gameId,
    from: 'system',
    message,
    ts: Date.now(),
  });

  // If this dealt damage to a permanent, it may create additional damage-received triggers.
  const battlefield = Array.isArray(game.state?.battlefield) ? game.state.battlefield : [];
  const targetPerm = battlefield.find((p: any) => p && String(p.id) === targetId);
  if (targetPerm && triggerInfo.damageAmount > 0) {
    processDamageReceivedTriggers(ctx, targetPerm, triggerInfo.damageAmount, (nextTrigger) => {
      if (dispatchDamageReceivedTrigger(ctx as any, nextTrigger)) {
        return;
      }

      (game.state as any).pendingDamageTriggers = (game.state as any).pendingDamageTriggers || {};
      (game.state as any).pendingDamageTriggers[nextTrigger.triggerId] = {
        sourceId: nextTrigger.sourceId,
        sourceName: nextTrigger.sourceName,
        controller: nextTrigger.controller,
        damageAmount: nextTrigger.damageAmount,
        triggerType: 'dealt_damage',
        targetType: nextTrigger.targetType,
        effect: nextTrigger.effect,
        ...(nextTrigger.effectMode ? { effectMode: nextTrigger.effectMode } : {}),
        ...(nextTrigger.attackingPlayerId ? { attackingPlayerId: nextTrigger.attackingPlayerId } : {}),
        targetRestriction: nextTrigger.targetRestriction,
      };
    });

  }

  runStateBasedActionsAfterFinishedAbility(ctx);
  if (typeof game.bumpSeq === 'function') game.bumpSeq();
  broadcastGame(io, game, gameId);
}
