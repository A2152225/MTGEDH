/**
 * socket/resolutionReflexiveManaPaymentChoiceHandler.ts
 *
 * Extracted from resolutionOptionChoiceEarlySpecialsConfirmCastPaymentHandlers.ts
 * (kept under the ~40KB ceiling): OPTION_CHOICE response for reflexive
 * "pay any amount of mana / pay {X}. When you do, ..." prompts
 * (reflexiveManaPaymentChoice). Pays from the pool, then puts the follow-up
 * on the stack (pushTriggeredAbility) with X / "that much" materialized.
 */

import type { Server } from "socket.io";
import { appendEvent } from "../db/index.js";
import type { ResolutionStep, ResolutionStepResponse } from "../state/resolution/index.js";
import { uid } from "../state/utils.js";
import { debugWarn } from "../utils/debug.js";
import {
  consumeReflexiveManaAmountFromPool,
  formatReflexiveManaAmount,
  getAvailableReflexiveManaAmountFromPool,
  materializeReflexiveFollowupText,
  parseReflexivePaymentChoiceAmount,
} from "../state/modules/reflexive-triggers.js";
import { materializePayXFollowupText } from "../state/modules/reflexivePayXWhenYouDo.js";
import { inferFollowupTargetMetadata } from "./resolutionDiscardTriggerUtils.js";
import {
  buildTriggeredAbilitySourceContext,
  getResolutionSourcePermanentSnapshot,
} from "./resolutionKeywordChoiceHandlers.js";
import { broadcastGame, emitToPlayer, getPlayerName } from "./util.js";

function extractId(sel: any): string | null {
  if (typeof sel === 'string') return sel;
  if (Array.isArray(sel) && sel.length > 0) return typeof sel[0] === 'string' ? sel[0] : (sel[0] as any)?.id || null;
  if (sel && typeof sel === 'object') return (sel as any).id || (sel as any).value || null;
  return null;
}

/** @returns true if the step was a reflexive mana payment choice (handled). */
export async function tryHandleReflexiveManaPaymentChoice(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const selectedOption = response.selections;
  const stepData = step as any;
  const playerId = response.playerId;
  // Queued for reflexive "pay any amount of mana / pay {X}. When you do, ..." (also combat attack triggers, Casal, etc.).
  if (stepData?.reflexiveManaPaymentChoice !== true) return false;

  const choiceId = extractId(selectedOption) || (response.cancelled ? 'decline' : null) || 'decline';
  const paidAmount = parseReflexivePaymentChoiceAmount(choiceId);
  // "Pay {X}" (Halo Forager): X can be 0, and paying {0} still counts as paying.
  const payX = stepData?.reflexiveManaPaymentPayX === true;
  const paidZeroX = payX && String(choiceId || '').trim().toLowerCase() === 'pay_0';
  const paymentUnit = (String(stepData?.reflexiveManaPaymentUnit || 'mana').trim() || 'mana') as any;
  const controllerId = String(stepData?.reflexiveManaPaymentController || playerId);
  const sourceName = String(stepData?.reflexiveManaPaymentSourceName || step.sourceName || 'Ability');
  const sourcePermanentId = String(stepData?.reflexiveManaPaymentSourcePermanentId || step.sourceId || '').trim();
  const sourcePermanentSnapshot = getResolutionSourcePermanentSnapshot(game, stepData, sourcePermanentId || undefined);
  const sourceContext = buildTriggeredAbilitySourceContext(sourcePermanentSnapshot);
  const followupText = String(stepData?.reflexiveManaPaymentFollowupText || '').trim();
  const resolvedStepId = String((step as any)?.id || '').trim();

  if (response.cancelled || choiceId === 'decline' || (paidAmount <= 0 && !paidZeroX)) {
    try {
      await appendEvent(gameId, (game as any).seq ?? 0, 'reflexiveManaPaymentResolve', {
        playerId: controllerId,
        sourceId: sourcePermanentId || undefined,
        sourceName,
        resolvedStepId: resolvedStepId || undefined,
        choiceId,
        paidAmount: 0,
        paymentUnit,
        followupText: followupText || undefined,
      });
    } catch (err) {
      debugWarn(1, '[Resolution] appendEvent(reflexiveManaPaymentResolve decline) failed:', err);
    }

    io.to(gameId).emit('chat', {
      id: `m_${Date.now()}`,
      gameId,
      from: 'system',
      message: `${sourceName}: ${getPlayerName(game, controllerId)} declined to pay.`,
      ts: Date.now(),
    });

    if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
    broadcastGame(io, game, gameId);
    return true;
  }

  const maxTimes = Math.floor(Number(stepData?.reflexiveManaPaymentMaxTimes || 0));
  if (maxTimes > 0 && paidAmount > maxTimes) {
    emitToPlayer(io, controllerId as any, 'error', { code: 'INVALID_CHOICE', message: `${sourceName}: you may pay at most ${maxTimes} time(s).` });
    return true;
  }
  const available = getAvailableReflexiveManaAmountFromPool(game.state, controllerId, paymentUnit);
  if (paidAmount > available) {
    emitToPlayer(io, controllerId as any, 'error', {
      code: 'INSUFFICIENT_MANA',
      message: `Cannot pay ${formatReflexiveManaAmount(paidAmount, paymentUnit)}: only ${available} available.`,
    });
    return true;
  }

  consumeReflexiveManaAmountFromPool(game.state, controllerId, paymentUnit, paidAmount);

  const effectText = materializeReflexiveFollowupText(
    payX ? materializePayXFollowupText(followupText, paidAmount) : followupText,
    sourceName,
    paidAmount,
  );
  const triggerId = uid('trigger');
  const targetMetadata = inferFollowupTargetMetadata(
    game,
    controllerId,
    sourceName,
    sourcePermanentId || undefined,
    effectText,
    sourcePermanentSnapshot,
  );
  const effectData = {
    reflexivePaymentAmount: paidAmount,
    paidManaAmount: paidAmount,
    paymentUnit,
    ...(payX ? { xValue: paidAmount } : {}),
  };
  const stackItem: any = {
    id: triggerId,
    type: 'triggered_ability',
    controller: controllerId,
    source: sourcePermanentId || null,
    ...(sourcePermanentId ? { permanentId: sourcePermanentId } : null),
    sourceName,
    description: effectText,
    effect: effectText,
    triggerType: 'reflexive_mana_payment',
    mandatory: true,
    ...targetMetadata,
    ...sourceContext,
    effectData,
  };

  game.state.stack = Array.isArray(game.state.stack) ? game.state.stack : [];
  game.state.stack.push(stackItem);

  try {
    await appendEvent(gameId, (game as any).seq ?? 0, 'reflexiveManaPaymentResolve', {
      playerId: controllerId,
      sourceId: sourcePermanentId || undefined,
      sourceName,
      resolvedStepId: resolvedStepId || undefined,
      choiceId,
      paidAmount,
      paymentUnit,
      followupText,
      effect: effectText,
      triggerId,
    });
  } catch (err) {
    debugWarn(1, '[Resolution] appendEvent(reflexiveManaPaymentResolve) failed:', err);
  }

  try {
    await appendEvent(gameId, (game as any).seq ?? 0, 'pushTriggeredAbility', {
      triggerId,
      sourceId: sourcePermanentId || null,
      ...(sourcePermanentId ? { permanentId: sourcePermanentId } : null),
      sourceName,
      controllerId,
      description: effectText,
      effect: effectText,
      triggerType: 'reflexive_mana_payment',
      mandatory: true,
      ...targetMetadata,
      ...sourceContext,
      effectData,
    });
  } catch (err) {
    debugWarn(1, '[Resolution] appendEvent(pushTriggeredAbility reflexive mana payment) failed:', err);
  }

  io.to(gameId).emit('chat', {
    id: `m_${Date.now()}`,
    gameId,
    from: 'system',
    message: `${sourceName}: ${getPlayerName(game, controllerId)} paid ${formatReflexiveManaAmount(paidAmount, paymentUnit)}.`,
    ts: Date.now(),
  });

  if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
  broadcastGame(io, game, gameId);
  return true;
}
