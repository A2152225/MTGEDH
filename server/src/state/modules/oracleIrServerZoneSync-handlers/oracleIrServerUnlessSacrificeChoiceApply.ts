/**
 * Origin parent: oracleIrServerZoneSync.ts
 * Cluster: resume unless-sacrifice / sacrifice-or-discard punisher answers.
 * Public: tryHandleUnlessSacrificeBatchChoice, resumeOracleIRUnlessSacrificesFromResolution
 */

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import {
  applyOracleIRStepsOnServer,
} from './oracleIrServerApplyOnServer.js';
import { buildOracleIRExecutionContext } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import {
  actionLikeBatchComplete,
  clearActionLikeBatch,
  getActionLikeBatch,
  recordActionLikeBatchChoice,
} from '../oracleIrActionLikeBatch.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { resumeOracleIRRemainingStepsFromResolution } from './oracleIrServerResumeAndChoiceApply.js';

function stampUnlessFollowUpContinuation(
  ctx: GameContext,
  continuation: readonly OracleEffectStep[],
  sourceId?: string,
): void {
  if (continuation.length === 0) return;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;
  const resumeJson = JSON.stringify(continuation);
  for (const queued of ResolutionQueueManager.getQueue(gameId).steps as any[]) {
    if (!queued || queued.status === 'completed') continue;
    if (sourceId && String(queued.sourceId || '').trim() && String(queued.sourceId || '').trim() !== sourceId) continue;
    const followUp = queued.type === ResolutionStepType.DISCARD_SELECTION
      || queued.type === ResolutionStepType.TARGET_SELECTION
      || queued.type === ResolutionStepType.GRAVEYARD_SELECTION;
    if (!followUp) continue;
    if (!String(queued.oracleIrResumeStepsJson || '').trim()) queued.oracleIrResumeStepsJson = resumeJson;
    if (queued.oracleIrSacrificeFrame && Array.isArray(queued.oracleIrSacrificeFrame.tail) && queued.oracleIrSacrificeFrame.tail.length === 0) {
      queued.oracleIrSacrificeFrame = { ...queued.oracleIrSacrificeFrame, tail: [...continuation] };
    }
  }
}

export function resumeOracleIRUnlessSacrificesFromResolution(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourceId?: string;
    sourceName?: string;
    steps: readonly OracleEffectStep[];
    choice: 'sacrifice' | 'discard' | 'decline';
    targetPlayerId?: PlayerID;
    chosenObjectIds?: readonly string[];
    xValue?: number;
    referenceAmount?: number;
  },
) {
  const boundSteps = params.steps.map((step) => {
    if (step.kind !== 'unless_sacrifices' || !params.targetPlayerId) return step;
    return {
      ...step,
      who: { kind: 'target_player' },
      steps: (step.steps || []).map((inner) => (
        inner.kind === 'lose_life' ? { ...inner, who: { kind: 'target_player' } } : inner
      )),
    } as OracleEffectStep;
  });
  const choiceBinding = {
    unlessSacrificesChoice: params.choice,
    ...(params.targetPlayerId ? { targetPlayerId: params.targetPlayerId } : {}),
    ...(Array.isArray(params.chosenObjectIds) ? { chosenObjectIds: [...params.chosenObjectIds] } : {}),
  };
  const irCtx = buildOracleIRExecutionContext(
    {
      controllerId: params.controller,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      selectorContext: choiceBinding,
      ...choiceBinding,
      ...(Number.isFinite(Number(params.xValue)) ? { xValue: Number(params.xValue) } : {}),
      ...(Number.isFinite(Number(params.referenceAmount))
        ? { referenceAmount: Math.max(0, Math.floor(Number(params.referenceAmount))) }
        : {}),
    },
    {
      targetPlayerId: params.targetPlayerId,
      ...(Array.isArray(params.chosenObjectIds) ? { chosenObjectIds: [...params.chosenObjectIds] } : {}),
      ...(Number.isFinite(Number(params.referenceAmount))
        ? { referenceAmount: Math.max(0, Math.floor(Number(params.referenceAmount))) }
        : {}),
    },
  );
  return applyOracleIRStepsOnServer(
    ctx,
    (ctx as any).state,
    boundSteps,
    irCtx,
    { allowOptional: true },
    {
      controller: params.controller,
      targetPlayerId: params.targetPlayerId,
    },
  );
}

export function tryHandleUnlessSacrificeBatchChoice(
  ctx: GameContext,
  step: any,
  choiceId: string,
): boolean {
  const batchId = String(step?.oracleIrActionLikeBatchId || '').trim();
  if (!batchId || step?.oracleIrUnlessSacrificesChoice !== true) return false;
  const playerId = String(step?.playerId || '').trim();
  const normalized = choiceId === 'discard' || choiceId === 'sacrifice' ? choiceId : 'decline';
  recordActionLikeBatchChoice((ctx as any).state, batchId, playerId, [normalized]);
  const batch = getActionLikeBatch((ctx as any).state, batchId);
  if (!actionLikeBatchComplete(batch) || !batch) return true;

  let steps: OracleEffectStep[] = [];
  try {
    const parsed = JSON.parse(String(batch.choiceStepJson || step?.oracleIrUnlessSacrificesStepsJson || '[]'));
    steps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
  } catch {
    steps = [];
  }
  const unlessStep = steps.find((entry) => entry.kind === 'unless_sacrifices') || steps[0];
  const continuation = steps.filter((entry) => entry !== unlessStep);
  clearActionLikeBatch((ctx as any).state, batchId);

  for (const expectedId of batch.expectedPlayerIds) {
    const recorded = String((batch.choices[expectedId] || [])[0] || 'decline');
    const choice = recorded === 'discard' || recorded === 'sacrifice' ? recorded : 'decline';
    if (!unlessStep) continue;
    const applied = resumeOracleIRUnlessSacrificesFromResolution(ctx, {
      controller: String(batch.controllerId || step?.oracleIrControllerId || expectedId).trim() as PlayerID,
      sourceId: batch.sourceId || String(step?.oracleIrSourceId || '').trim() || undefined,
      sourceName: batch.sourceName || String(step?.oracleIrSourceName || '').trim() || undefined,
      steps: [unlessStep],
      choice,
      targetPlayerId: expectedId as PlayerID,
      ...(Number.isFinite(Number(step?.oracleIrXValue)) ? { xValue: Number(step.oracleIrXValue) } : {}),
      ...(Number.isFinite(Number(step?.oracleIrReferenceAmount))
        ? { referenceAmount: Math.max(0, Math.floor(Number(step.oracleIrReferenceAmount))) }
        : {}),
    });
    const pendingChoice = (applied?.skippedSteps || []).some((skipped) => skipped.kind === 'sacrifice' || skipped.kind === 'discard' || skipped.kind === 'unless_sacrifices')
      || (applied?.automationGaps || []).some((gap) => ['sacrifice', 'discard', 'unless_sacrifices'].includes(String(gap.stepKind || '')));
    if (pendingChoice) {
      stampUnlessFollowUpContinuation(
        ctx,
        continuation,
        batch.sourceId || String(step?.oracleIrSourceId || '').trim() || undefined,
      );
      return true;
    }
  }

  if (continuation.length > 0) {
    resumeOracleIRRemainingStepsFromResolution(ctx, {
      controller: String(batch.controllerId || step?.oracleIrControllerId || step?.playerId || '').trim() as PlayerID,
      sourceId: batch.sourceId || String(step?.oracleIrSourceId || '').trim() || undefined,
      sourceName: batch.sourceName || String(step?.oracleIrSourceName || '').trim() || undefined,
      steps: continuation,
      ...(Number.isFinite(Number(step?.oracleIrXValue)) ? { xValue: Number(step.oracleIrXValue) } : {}),
    });
  }
  return true;
}
