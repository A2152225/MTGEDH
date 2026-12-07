/**
 * Extracted from triggerReflexiveWhenYouDoQueueUtils.ts:
 * maybeQueueReflexiveAnyAmountManaPayment.
 * Cluster moved: maybeQueueReflexiveAnyAmountManaPayment.
 * No exclusive parent helpers (OUT->IN empty).
 * Parent keeps public exports and imports this leaf for internal dispatch.
 *
 * Leaf must not import triggerReflexiveWhenYouDoQueueUtils.ts or
 * triggerReflexiveWhenYouDoQueueUtils-handlers/index.ts.
 */

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { GameContext } from '../../context.js';
import { debug } from '../../../utils/debug.js';
import { ResolutionStepType } from '../../resolution/index.js';
import { queueResolveTopOfStackPrompt } from '../resolutionPromptEvents.js';
import {
  buildTriggerSourcePermanentSnapshot,
  getTriggerSourcePermanent,
} from '../triggerSourceUtils.js';
import {
  buildReflexivePaymentAmountOptions,
  getAvailableReflexiveManaAmountFromPool,
  parseReflexiveAnyAmountManaPayment,
} from '../reflexive-triggers.js';
import { parseReflexiveRepeatCostPayment, withRepeatCostPaymentRider } from '../reflexiveRepeatCostPayment.js';
import { parseReflexivePayXWhenYouDo } from '../reflexivePayXWhenYouDo.js';

export function maybeQueueReflexiveAnyAmountManaPayment(
  ctx: GameContext,
  item: any,
  triggerController: PlayerID,
  sourceName: string,
  sourceId: string,
  descriptionIn: string,
): boolean {
  const description = withRepeatCostPaymentRider(descriptionIn, [
    item?.sourcePermanentSnapshot?.card?.oracle_text, item?.card?.oracle_text, item?.oracleText,
    getTriggerSourcePermanent((ctx as any).state, item)?.card?.oracle_text,
  ]);
  const repeat = parseReflexiveRepeatCostPayment(description);
  const parsed: any = parseReflexiveAnyAmountManaPayment(description)
    || (repeat ? { paymentUnit: repeat.cost, followupText: repeat.followupText, maxTimes: repeat.maxTimes } : null)
    || parseReflexivePayXWhenYouDo(description);
  if (!parsed) return false;

  if ((ctx as any).isReplaying) {
    debug(2, `[resolveTopOfStack] Reflexive any-amount payment for ${sourceName}: skipping prompt discovery during replay`);
    return true;
  }

  const maxAmount = Math.min(
    getAvailableReflexiveManaAmountFromPool((ctx as any).state, String(triggerController), parsed.paymentUnit),
    Number(parsed.maxTimes || Number.MAX_SAFE_INTEGER),
  );
  // "Pay {X}": X can be 0, so the prompt is offered even with no mana available.
  if (maxAmount <= 0 && parsed.payX !== true) {
    debug(2, `[resolveTopOfStack] Reflexive any-amount payment for ${sourceName}: no payable mana available`);
    return true;
  }

  const sourcePermanentId = String((item as any).source || (item as any).permanentId || '').trim();
  const promptSourceId = sourcePermanentId || String(sourceId || '').trim();
  const triggerStackItemId = String((item as any).id || sourceId || '').trim();
  const sourcePermanentSnapshot = buildTriggerSourcePermanentSnapshot(getTriggerSourcePermanent((ctx as any).state, item));
  const paymentUnitLabel = parsed.paymentUnit === 'mana' ? 'mana' : parsed.paymentUnit;

  queueResolveTopOfStackPrompt(ctx, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: triggerController as PlayerID,
    sourceId: promptSourceId || undefined,
    sourceName,
    sourceImage: (item as any)?.card?.image_uris?.small || (item as any)?.card?.image_uris?.normal,
    description: parsed.payX === true
      ? `${sourceName}: You may pay {X} (choose X).`
      : parsed.maxTimes
      ? `${sourceName}: You may pay ${paymentUnitLabel} up to ${maxAmount} time(s).`
      : `${sourceName}: You may pay any amount of ${paymentUnitLabel}.`,
    mandatory: false,
    options: parsed.payX === true
      ? [
          { id: 'pay_0', label: 'Pay {0}', description: 'Trigger the reflexive follow-up with X = 0.' },
          ...buildReflexivePaymentAmountOptions(Math.max(0, maxAmount), parsed.paymentUnit),
        ]
      : buildReflexivePaymentAmountOptions(maxAmount, parsed.paymentUnit),
    ...(parsed.payX === true ? { reflexiveManaPaymentPayX: true } : null),
    minSelections: 1,
    maxSelections: 1,
    reflexiveManaPaymentChoice: true,
    reflexiveManaPaymentUnit: parsed.paymentUnit,
    reflexiveManaPaymentMaxAmount: maxAmount,
    ...(parsed.maxTimes ? { reflexiveManaPaymentMaxTimes: Number(parsed.maxTimes) } : null),
    reflexiveManaPaymentFollowupText: parsed.followupText,
    reflexiveManaPaymentOriginalEffect: description,
    reflexiveManaPaymentController: String(triggerController),
    reflexiveManaPaymentSourceName: sourceName,
    reflexiveManaPaymentSourcePermanentId: sourcePermanentId || undefined,
    reflexiveManaPaymentTriggerStackItemId: triggerStackItemId || undefined,
    ...(sourcePermanentSnapshot ? { sourcePermanentSnapshot } : null),
  } as any);

  debug(2, `[resolveTopOfStack] Deferred reflexive any-amount payment trigger for ${sourceName} (${triggerController})`);
  return true;
}

