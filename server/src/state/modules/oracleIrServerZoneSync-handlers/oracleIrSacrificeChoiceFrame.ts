// Origin: oracleIrServerZoneSync.ts, mandatory counted sacrifice prompt chain.
// Entries: queueCountedSacrifice, validateSacrificeAnswer, resolveSacrificeAnswer.
// A queued step owns the continuation; no process-local state is needed on reload.
import { randomUUID } from 'node:crypto';
import type { GameState, PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import {
  answerObjectChoice, createResolutionInputs, readResolutionInput,
  type ObjectChoiceAddress, type ResolutionInputs,
} from '../../../../../rules-engine/src/oracleIRResolutionSlots.js';
import { planSacrificeChoices } from '../../../../../rules-engine/src/oracleIRSacrificeChoiceSlots.js';
import {
  deserializeAppliedStepKindsFromEvent, deserializeStepLedgerFromEvent,
} from '../../../../../rules-engine/src/oracleIRStepLedgerRuntime.js';
import { appendEvent } from '../../../db/index.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType, type ResolutionStep } from '../../resolution/index.js';
import { readOracleIrLedgerPersistFields } from '../oracleIrTransitionPipeline.js';
import { appendQueuedResolutionPromptEvent } from '../resolutionPromptEvents.js';
import { clearResumedPlayerChoiceGaps } from './oracleIrAnsweredChoiceGaps.js';
import type { QueueSacrificeChoicePromptsFromOracleIRResult } from './oracleIrServerApplyDeps.js';
import type { applyOracleIRStepsOnServer } from './oracleIrServerApplyOnServer.js';

type Sacrifice = Extract<OracleEffectStep, { kind: 'sacrifice' }>;
type Frame = {
  step: Sacrifice;
  tail: readonly OracleEffectStep[];
  context: OracleIRExecutionContext;
  inputs: ResolutionInputs;
  next: ObjectChoiceAddress;
  ledger: ReturnType<typeof readOracleIrLedgerPersistFields>;
};
type Prompt = ResolutionStep & { oracleIrSacrificeFrame: Frame };

export function isSacrificeFramePrompt(step: ResolutionStep): step is Prompt {
  return step.type === ResolutionStepType.TARGET_SELECTION && 'oracleIrSacrificeFrame' in step;
}

function enqueue(ctx: GameContext, frame: Frame) {
  const { inputs, next, context, step } = frame;
  const slot = readResolutionInput(inputs, next);
  if (slot?.status !== 'pending') throw new Error('Expected an open sacrifice slot');
  const battlefield = new Map(ctx.state.battlefield.map(p => [p.id, p]));
  const validTargets = slot.eligibleIds.map(id => {
    const card = battlefield.get(id)?.card;
    return { id, label: card?.name || id, description: card?.type_line || 'Permanent' };
  });
  const prompt = ResolutionQueueManager.addStep(ctx.gameId, {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: next.playerId,
    mandatory: true,
    sourceId: context.sourceId,
    sourceName: context.sourceName,
    description: `${context.sourceName || 'Ability'}: ${step.raw}`,
    targetDescription: `Choose ${slot.min} permanents to sacrifice`,
    targetTypes: ['permanent'],
    validTargets,
    minTargets: slot.min,
    maxTargets: slot.max,
    // Only spell choices defer spell finalization. A self-cast trigger's
    // source can still be on the stack waiting to resolve independently.
    ...(!inputs.castStackItemId ? { oracleIrChoiceStepJson: JSON.stringify([step]) } : {}),
    oracleIrControllerId: context.controllerId,
    oracleIrSacrificeFrame: frame,
  } as Parameters<typeof ResolutionQueueManager.addStep>[1]);
  appendQueuedResolutionPromptEvent(ctx, {
    playerId: next.playerId, sourceId: context.sourceId, queuedResolutionStep: prompt,
  });
}

/** Only intercept gaps explicitly emitted by the counted planner. */
export function queueCountedSacrifice(
  ...[ctx, state, result, params]: Parameters<QueueSacrificeChoicePromptsFromOracleIRResult>
): boolean {
  const gap = result.automationGaps?.find(g => typeof g.metadata?.sacrificeChoiceIndex === 'number');
  if (!gap) return false;
  if (!ctx.gameId || ctx.gameId === 'unknown' || ctx.isReplaying) return true;
  const step = result.skippedSteps.find(s => s.kind === 'sacrifice' && s.raw === gap.raw);
  if (step?.kind !== 'sacrifice') throw new Error('Missing deferred sacrifice');
  const index = Number(gap.metadata?.sacrificeChoiceIndex);
  const ir = params.irCtx;
  // Whitelist data, not runtime bridges, mutable maps or callbacks.
  const context: OracleIRExecutionContext = {
    controllerId: params.controller, sourceId: params.sourceId, sourceName: params.sourceName,
    currentStepIndex: index, sourceObjectType: ir.sourceObjectType,
    targetPlayerId: params.targetPlayerId ?? ir.targetPlayerId,
    targetOpponentId: ir.targetOpponentId, targetOwnerId: ir.targetOwnerId,
    abilityTargetPlayerId: ir.abilityTargetPlayerId, chosenObjectIds: ir.chosenObjectIds,
    eachOfThoseOpponents: ir.eachOfThoseOpponents, damagedPlayerId: ir.damagedPlayerId,
    playersWhoDidThisWay: ir.playersWhoDidThisWay,
    targetPermanentId: ir.targetPermanentId, targetCreatureId: ir.targetCreatureId,
    targetSpellId: ir.targetSpellId, selectorContext: ir.selectorContext,
    xValue: ir.xValue, referenceAmount: result.lastReferenceAmount ?? ir.referenceAmount,
    scalarOutcomes: result.scalarOutcomes ?? ir.scalarOutcomes,
    sourceManaSpentTotal: ir.sourceManaSpentTotal, sourceManaColorsSpent: ir.sourceManaColorsSpent,
    countersRemovedThisWay: ir.countersRemovedThisWay,
    lastSacrificedPermanents: ir.lastSacrificedPermanents, lastDiscardedCards: ir.lastDiscardedCards,
    alternateCostPaid: ir.alternateCostPaid, paidAlternateCostRaw: ir.paidAlternateCostRaw,
  };
  const inputs = ir.resolutionInputs ?? createResolutionInputs(randomUUID());
  const plan = planSacrificeChoices(state, step, context, inputs, index);
  if (plan?.status !== 'pending') throw new Error('Invalid deferred sacrifice');
  enqueue(ctx, {
    step, tail: result.pendingContinuationSteps ?? [], context,
    inputs: plan.inputs, next: plan.next, ledger: readOracleIrLedgerPersistFields(state),
  });
  return true;
}

function advance(state: GameState, frame: Frame, player: PlayerID, ids: readonly string[]) {
  const { inputs, next, step, context } = frame;
  if (next.playerId !== player || readResolutionInput(inputs, next)?.status !== 'pending') return null;
  const answered = answerObjectChoice(inputs, inputs.frameId, next, ids);
  const plan = planSacrificeChoices(state, step, context, answered, next.stepIndex);
  return plan?.status === 'stale' ? null : plan;
}

/** Run before consuming a step, including rechecking the other players' saved choices. */
export function validateSacrificeAnswer(state: GameState, prompt: Prompt, player: PlayerID, ids: unknown): boolean {
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) return false;
  try {
    return !!advance(state, prompt.oracleIrSacrificeFrame, player, ids);
  } catch {
    return false;
  }
}

export function resolveSacrificeAnswer(
  ctx: GameContext, prompt: Prompt, player: PlayerID, ids: string[], apply: typeof applyOracleIRStepsOnServer,
): void {
  const frame = prompt.oracleIrSacrificeFrame;
  const plan = advance(ctx.state, frame, player, ids);
  if (!plan || ctx.isReplaying) return;
  // This is a player action, not a zone move. Only the final IR pass saves
  // effectProgramZoneMove events, grouped with this answer by undo.
  appendEvent(ctx.gameId, Number(ctx.seq?.value ?? 0), 'oracleIrObjectChoiceResolve', {
    resolvedStepId: prompt.id, playerId: player, frameId: frame.inputs.frameId,
    address: frame.next, selectedIds: ids,
  });
  if (plan.status === 'pending') {
    enqueue(ctx, { ...frame, next: plan.next, inputs: plan.inputs });
    return;
  }
  clearResumedPlayerChoiceGaps(ctx.state, [frame.step], frame.context);
  apply(ctx, ctx.state, [frame.step, ...frame.tail], {
    ...frame.context, resolutionInputs: plan.inputs,
    stepLedger: deserializeStepLedgerFromEvent(frame.ledger.oracleIrStepLedger),
    appliedStepKinds: deserializeAppliedStepKindsFromEvent(frame.ledger.oracleIrAppliedStepKinds),
  }, {}, { controller: frame.context.controllerId, targetPlayerId: frame.context.targetPlayerId });
}
