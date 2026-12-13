// server/src/state/modules/reflexiveWhenYouDoStackQueue.ts
// Puts a reflexive "When you do, ..." follow-up (CR 603.12) on the stack after the Oracle IR
// executor applied its antecedent. The executor only defers the clause; this module is the one
// place that queues it (created-token shape and the generic shape) or records an honest gap.

import type { PlayerID } from '../../../../shared/src/index.js';
import type { GameContext } from '../context.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { appendEvent } from '../../db/index.js';
import { uid } from '../utils.js';
import { buildTriggerSourcePermanentSnapshot, getTriggerSourcePermanent } from './triggerSourceUtils.js';
import { inferTriggeredAbilityTargetMetadata } from './inferTriggeredAbilityTargetMetadata.js';
import { isReflexiveSacrificedCreatureDamageText } from './triggerReflexiveSacrificeDamageQueueUtils.js';
import { recordUnqueuedReflexiveWhenYouDoGaps } from './reflexiveWhenYouDoUnqueuedGap.js';

export type ReflexiveStepLike = { kind?: string; timing?: string; raw?: string; effect?: string; optional?: boolean };

export interface ReflexiveQueueParams {
  controller: PlayerID;
  sourceName?: string;
  sourceId?: string;
  triggerItem?: any;
}

export function stripReflexiveWhenYouDoPrefix(text: string): string {
  return String(text || '')
    .replace(/^when you do(?: so)?,?\s*/i, '')
    .trim();
}

/** Push one reflexive follow-up trigger and persist it (pushTriggeredAbility) for replay. */
export function pushReflexiveWhenYouDoStackItem(
  ctx: GameContext,
  state: any,
  step: ReflexiveStepLike,
  params: ReflexiveQueueParams,
  extra: { chosenObjectIds?: readonly string[]; effectData?: Record<string, unknown>; referenceAmount?: number } = {},
): boolean {
  const followup = stripReflexiveWhenYouDoPrefix(String(step.effect || step.raw || '').trim());
  const controller = String(params.controller || '').trim();
  if (!followup || !controller) return false;
  const sourceName = String(params.sourceName || params.triggerItem?.sourceName || 'Delayed trigger').trim() || 'Delayed trigger';
  const sourceId = String(params.sourceId || params.triggerItem?.source || params.triggerItem?.permanentId || '').trim();
  const sourcePermanentSnapshot = buildTriggerSourcePermanentSnapshot(
    getTriggerSourcePermanent(state, params.triggerItem || { source: sourceId, permanentId: sourceId }),
  );
  const targetMetadata = inferTriggeredAbilityTargetMetadata(followup);
  const chosenObjectIds = extra.chosenObjectIds ? [...extra.chosenObjectIds] : undefined;
  const carriedReference = Number(extra.referenceAmount);
  const referenceAmount = Number.isFinite(carriedReference) ? Math.max(0, Math.floor(carriedReference)) : undefined;
  const effectData = {
    ...(extra.effectData || {}),
    ...(referenceAmount !== undefined ? { referenceAmount } : {}),
    originalEffect: String(step.raw || step.effect || '').trim() || followup,
  };
  const triggerId = uid('trigger');
  const stackItem = {
    id: triggerId,
    type: 'triggered_ability',
    controller,
    source: sourceId || null,
    ...(sourceId ? { permanentId: sourceId } : {}),
    sourceName,
    description: followup,
    effect: followup,
    triggerType: 'reflexive_when_you_do',
    mandatory: !/\byou may\b/i.test(followup),
    ...targetMetadata,
    ...(chosenObjectIds ? { chosenObjectIds } : {}),
    sourcePermanentSnapshot,
    effectData,
    ...(referenceAmount !== undefined ? { referenceAmount } : {}),
    card: sourcePermanentSnapshot?.card || params.triggerItem?.card,
  } as any;

  state.stack = Array.isArray(state.stack) ? state.stack : [];
  state.stack.push(stackItem);

  const gameId = String((ctx as any).gameId || '').trim();
  if (gameId && gameId !== 'unknown') {
    try {
      appendEvent(gameId, Number((ctx as any).seq?.value ?? (ctx as any).seq ?? state.seq ?? 0), 'pushTriggeredAbility', {
        triggerId,
        sourceId: sourceId || null,
        ...(sourceId ? { permanentId: sourceId } : {}),
        sourceName,
        controllerId: controller,
        description: followup,
        effect: followup,
        triggerType: 'reflexive_when_you_do',
        mandatory: stackItem.mandatory,
        ...targetMetadata,
        sourcePermanentSnapshot,
        card: stackItem.card,
        effectData,
        ...(referenceAmount !== undefined ? { referenceAmount } : {}),
        ...(chosenObjectIds ? { chosenObjectIds } : {}),
      });
    } catch (err) {
      debugWarn(1, `[oracle-ir] appendEvent(pushTriggeredAbility reflexive when-you-do) failed for ${sourceName}:`, err);
    }
  }
  debug(2, `[oracle-ir] Queued reflexive when-you-do follow-up for ${sourceName}`);
  return true;
}

/**
 * Generic "<antecedent>. When you do, <follow-up>" (Earth Rumble: "Earthbend 2. When you do, up to
 * one target creature you control fights target creature an opponent controls"). The follow-up
 * triggers only when the antecedent step right before it was applied (CR 603.12). When that can't
 * be told apart (an optional step was skipped in the same run), record a gap instead of guessing.
 */
function snapshotExiledCards(cards: readonly any[] | undefined): any[] {
  if (!Array.isArray(cards)) return [];
  return cards.map((card) => {
    const nested = card?.card && typeof card.card === 'object' ? card.card : undefined;
    return {
      id: card?.id,
      name: card?.name || nested?.name,
      type_line: card?.type_line || nested?.type_line,
      power: card?.power ?? nested?.power,
      toughness: card?.toughness ?? nested?.toughness,
      cmc: card?.cmc ?? card?.mana_value ?? nested?.cmc ?? nested?.mana_value,
      mana_value: card?.mana_value ?? card?.cmc ?? nested?.mana_value ?? nested?.cmc,
      ...(nested ? {
        card: {
          name: nested.name,
          type_line: nested.type_line,
          power: nested.power,
          toughness: nested.toughness,
          cmc: nested.cmc,
          mana_value: nested.mana_value,
        },
      } : {}),
    };
  }).filter((card) => card.id || card.name);
}

export function queueGenericReflexiveWhenYouDoFollowups(
  ctx: GameContext,
  state: any,
  result: {
    readonly appliedSteps?: readonly ReflexiveStepLike[];
    readonly skippedSteps?: readonly ReflexiveStepLike[];
    readonly lastExiledCards?: readonly any[];
    readonly lastMovedCards?: readonly any[];
    readonly lastReferenceAmount?: number;
  },
  delayedSteps: readonly ReflexiveStepLike[],
  params: ReflexiveQueueParams,
): void {
  // Trigger-level reflexive riders are queued by the trigger rider path.
  if (params.triggerItem?.reflexiveWhenYouDo) return;
  const applied = Array.isArray(result.appliedSteps) ? result.appliedSteps : [];
  const skippedOptional = (Array.isArray(result.skippedSteps) ? result.skippedSteps : [])
    .some((step) => step?.optional === true || /^you may\b/i.test(String(step?.raw || '').trim()));
  const antecedentExiled = snapshotExiledCards(
    Array.isArray(result.lastExiledCards) && result.lastExiledCards.length > 0
      ? result.lastExiledCards
      : result.lastMovedCards,
  );
  const unqueued: ReflexiveStepLike[] = [];
  for (const step of delayedSteps) {
    // Sacrificed-creature damage reflexives run inline / via their own queue.
    if (isReflexiveSacrificedCreatureDamageText(`${step?.raw || ''} ${step?.effect || ''}`)) continue;
    const index = applied.indexOf(step);
    const antecedent = index > 0 ? applied[index - 1] : undefined;
    // The antecedent never happened: a reflexive trigger simply doesn't trigger. A "When you <verb> ... this
    // way" step already sits behind the condition that checked the antecedent (and may run on a resume).
    const gatedThisWay = (step as { reflexiveThisWay?: boolean }).reflexiveThisWay === true;
    if (!gatedThisWay && (!antecedent || String(antecedent.kind || '') === 'schedule_delayed_trigger')) continue;
    const followupText = `${step?.raw || ''} ${step?.effect || ''}`;
    const exiledCards = /exiled (?:card|creature)/i.test(followupText) ? antecedentExiled : [];
    const carriedReference = Number(result.lastReferenceAmount);
    const referenceAmount = /that (?:much|many)/i.test(followupText) && Number.isFinite(carriedReference)
      ? Math.max(0, carriedReference)
      : undefined;
    if (skippedOptional || !pushReflexiveWhenYouDoStackItem(ctx, state, step, params, {
      ...(exiledCards.length > 0 ? { effectData: { lastExiledCards: exiledCards } } : {}),
      ...(referenceAmount !== undefined ? { referenceAmount } : {}),
    })) {
      unqueued.push(step);
    }
  }
  if (unqueued.length > 0) recordUnqueuedReflexiveWhenYouDoGaps(state, unqueued, params);
}
