// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: applyScheduleDelayedTriggerStep.
// Public entry: applyScheduleDelayedTriggerStep.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import {
  DelayedTriggerTiming,
  createDelayedTrigger,
  createDelayedTriggerRegistry,
  createWhenDealtDamageThisTurnTrigger,
  registerDelayedTrigger,
} from './delayedTriggeredAbilities';
import { delayedEffectWithTokenCounterRider } from './oracleIRExecutorTokenEntersWithCountersRider';

export function applyScheduleDelayedTriggerStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'schedule_delayed_trigger' }>,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastMovedBattlefieldPermanentIds?: readonly string[] }
): BattlefieldStepHandlerResult {
  const raw = `${String(step.raw || '')} ${String(step.effect || '')}`.trim();
  const isReflexiveWhenYouDo = /^when you do(?: so)?\b/i.test(String(step.raw || '').trim())
    || /^when you do(?: so)?\b/i.test(String(step.effect || '').trim())
    || /\bwhen you do(?: so)?,/i.test(raw);
  // Reflexive "When you do" fires immediately after the antecedent (CR 603.12).
  // The server queues it as a stack trigger; do not wait for the next end step.
  if (isReflexiveWhenYouDo && step.timing === 'on_event') {
    return {
      applied: true,
      state,
      // The server queues it (or records a gap when it cannot); nothing is on the stack yet.
      log: ['Deferred reflexive when-you-do trigger to server'],
    };
  }

  // "When that creature leaves the battlefield this turn" / "When it regenerates this way":
  // the server registers a watcher from the step itself; never default these to the end step.
  if (step.timing === 'on_event' && /^when (?:it|that creature|the targeted creature|the creature|this creature|this artifact|that permanent) (?:regenerates this way|leaves the battlefield this turn)\b/i.test(String(step.raw || '').trim())) {
    return { applied: true, state, log: ['Deferred event watcher to server'] };
  }

  // "When you next cast ... this turn, copy it": the server's next-cast registry (delayedSpellCopiesThisTurn)
  // owns these; scheduling them for the end step would copy nothing at the wrong time.
  if (step.timing === 'on_event' && /^(?:if you do,\s*)?when you next cast\b/i.test(String(step.raw || '').trim())) {
    return { applied: true, state, log: ['Deferred next-cast rider to server'] };
  }

  const controllerId = (String(ctx.controllerId || '').trim() || ctx.controllerId) as PlayerID;
  const currentTurn = Number((state as any).turnNumber ?? (state as any).turn ?? 0) || 0;
  const targetPermanentId = String(ctx.targetPermanentId || ctx.targetCreatureId || '').trim() || undefined;
  const lastAntecedentBattlefieldPermanentIds = Array.from(new Set([
    ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds)
      ? ctx.lastAntecedentBattlefieldPermanentIds.map((id) => String(id || '').trim()).filter(Boolean)
      : []),
    ...(targetPermanentId ? [targetPermanentId] : []),
  ]));
  const baseChosenObjectIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
    ? ctx.selectorContext.chosenObjectIds
        .map((id: unknown) => String(id || '').trim())
        .filter(Boolean)
    : undefined;
  const recentBattlefieldIds = Array.isArray(runtime?.lastMovedBattlefieldPermanentIds)
    ? runtime?.lastMovedBattlefieldPermanentIds.map(id => String(id || '').trim()).filter(Boolean)
    : [];
  const chosenObjectIds = (() => {
    const merged = [...(baseChosenObjectIds || []), ...recentBattlefieldIds];
    return merged.length > 0 ? Array.from(new Set(merged)) : undefined;
  })();
  const targetPlayerId = String(ctx.selectorContext?.targetPlayerId || '').trim() || undefined;
  const targetOpponentId = String(ctx.selectorContext?.targetOpponentId || '').trim() || undefined;

  if (step.timing === 'when_dealt_damage') {
    const watchingPermanentId =
      targetPermanentId
      || (Array.isArray(chosenObjectIds) && chosenObjectIds.length > 0 ? chosenObjectIds[0] : '');
    if (!watchingPermanentId) {
      return {
        applied: false,
        message: `Skipped dealt-damage delayed trigger (no watched permanent): ${step.raw}`,
        reason: 'no_deterministic_target',
      };
    }

    const delayedTrigger = createWhenDealtDamageThisTurnTrigger(
      String(ctx.sourceId || ctx.sourceName || 'oracle-ir'),
      String(ctx.sourceName || 'Delayed dealt-damage trigger'),
      controllerId,
      watchingPermanentId,
      step.effect,
      currentTurn,
      {
        targets: [watchingPermanentId],
        eventDataSnapshot: {
          sourceId: String(ctx.sourceId || '').trim() || undefined,
          sourceControllerId: String(controllerId || '').trim() || undefined,
          targetPermanentId: watchingPermanentId,
          chosenObjectIds: [watchingPermanentId],
          targetPlayerId,
          targetOpponentId,
        },
      }
    );

    if (step.damageSourceFilter) {
      (delayedTrigger as any).effectData = { ...((delayedTrigger as any).effectData || {}), damageSourceFilter: step.damageSourceFilter };
    }
    const registry = (state as any).delayedTriggerRegistry || createDelayedTriggerRegistry();
    const nextRegistry = registerDelayedTrigger(registry, delayedTrigger);
    return {
      applied: true,
      state: {
        ...(state as any),
        delayedTriggerRegistry: nextRegistry,
      } as GameState,
      log: [`Scheduled repeating dealt-damage watcher on ${watchingPermanentId}`],
    };
  }

  const timing =
    step.timing === 'your_next_end_step'
      ? DelayedTriggerTiming.YOUR_NEXT_END_STEP
      : step.timing === 'next_upkeep'
        ? DelayedTriggerTiming.NEXT_UPKEEP
        : step.timing === 'your_next_upkeep'
          ? DelayedTriggerTiming.YOUR_NEXT_UPKEEP
          : step.timing === 'next_end_of_combat'
            ? DelayedTriggerTiming.END_OF_COMBAT
            : step.timing === 'their_next_draw_step'
              ? DelayedTriggerTiming.THEIR_NEXT_DRAW_STEP
              : DelayedTriggerTiming.NEXT_END_STEP;

  const delayedTrigger = createDelayedTrigger(
    String(ctx.sourceId || ctx.sourceName || 'oracle-ir'),
    String(ctx.sourceName || 'Delayed trigger'),
    controllerId,
    timing,
    delayedEffectWithTokenCounterRider(step, state, ctx),
    currentTurn,
    {
      ...(Array.isArray(chosenObjectIds) && chosenObjectIds.length > 0 ? { targets: [...chosenObjectIds] } : {}),
      eventDataSnapshot: {
        sourceId: String(ctx.sourceId || '').trim() || undefined,
        sourceControllerId: String(controllerId || '').trim() || undefined,
        targetPermanentId,
        chosenObjectIds,
        targetPlayerId,
        targetOpponentId,
      },
      effectData: {
        ...(lastAntecedentBattlefieldPermanentIds.length > 0 ? { lastAntecedentBattlefieldPermanentIds } : {}),
        ...(Array.isArray(step.steps) && step.steps.length > 0 ? { steps: step.steps } : {}),
      },
    }
  );

  const registry = (state as any).delayedTriggerRegistry || createDelayedTriggerRegistry();
  const nextRegistry = registerDelayedTrigger(registry, delayedTrigger);
  return {
    applied: true,
    state: {
      ...(state as any),
      delayedTriggerRegistry: nextRegistry,
    } as GameState,
    log: [`Scheduled delayed trigger for ${timing.replace(/_/g, ' ')}`],
  };
}

