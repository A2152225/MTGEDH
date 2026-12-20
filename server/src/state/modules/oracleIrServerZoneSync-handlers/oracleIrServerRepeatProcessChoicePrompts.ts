/**
 * Origin parent: oracleIrServerApplyOnServer.ts
 * Cluster: "You may repeat this process any number of times" (Forbidden Ritual).
 * Public: queueRepeatProcessChoicePromptsFromOracleIRResult, resumeOracleIRRepeatProcessFromResolution
 */

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext, OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { attachOracleIrResumeMetadata } from '../oracleIrServerPromptResumeUtils.js';
import { resumeOracleIRStepWithChoiceFromResolution } from './oracleIrServerResumeAndChoiceApply.js';

function findRepeatWrapper(steps: readonly OracleEffectStep[] | undefined): Extract<OracleEffectStep, { kind: 'conditional' }> | undefined {
  for (const step of steps || []) {
    if (step.kind === 'conditional' && /you may repeat this process/i.test(String(step.raw || step.condition?.raw || ''))) {
      return step;
    }
    if (step.kind === 'conditional') {
      const nested = findRepeatWrapper((step as any).steps);
      if (nested) return nested;
    }
  }
  return undefined;
}

export function queueRepeatProcessChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  _state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
    steps?: readonly OracleEffectStep[];
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;
  const blockingChoice = (result.automationGaps || []).some((gap) => (
    gap.classification === 'player_choice'
    && !/you may repeat this process/i.test(String(gap.raw || gap.message || ''))
  ));
  if (blockingChoice) return;
  if ((result.pendingContinuationSteps || []).some((step) => !/you may repeat this process/i.test(String(step.raw || '')))) return;

  const wrapper = findRepeatWrapper(params.steps)
    || findRepeatWrapper(result.appliedSteps as OracleEffectStep[])
    || findRepeatWrapper(result.skippedSteps as OracleEffectStep[])
    || findRepeatWrapper(result.pendingOptionalSteps as OracleEffectStep[]);
  if (!wrapper) return;
  const alreadyQueued = (ResolutionQueueManager.getQueue(gameId).steps as any[]).some(
    (step) => step?.oracleIrRepeatProcessChoice === true && step.status !== 'completed',
  );
  if (alreadyQueued) return;

  ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
    type: ResolutionStepType.OPTION_CHOICE,
    playerId: params.controller,
    description: `${params.sourceName || 'Spell'}: You may repeat this process`,
    mandatory: false,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    options: [
      { id: 'repeat', label: 'Repeat', description: 'Repeat this process' },
      { id: 'decline', label: 'Stop', description: 'Do not repeat this process' },
    ],
    minSelections: 1,
    maxSelections: 1,
    optionalPaymentPrompt: true,
    optionalPaymentPayChoiceId: 'repeat',
    optionalPaymentDeclineChoiceId: 'decline',
    oracleIrRepeatProcessChoice: true,
    oracleIrChoiceStepJson: JSON.stringify([wrapper]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  } as any, result, params) as any);
}

export function resumeOracleIRRepeatProcessFromResolution(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourceId?: string;
    sourceName?: string;
    steps: readonly OracleEffectStep[];
    choice: 'repeat' | 'decline';
  },
): void {
  if (params.choice !== 'repeat') return;
  resumeOracleIRStepWithChoiceFromResolution(ctx, {
    controller: params.controller,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    steps: params.steps,
    selectorContext: { repeatProcessChoice: 'repeat' },
    allowOptional: true,
  });
}
