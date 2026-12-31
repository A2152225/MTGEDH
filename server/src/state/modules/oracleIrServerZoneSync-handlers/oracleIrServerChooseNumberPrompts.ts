// Origin parent: server/src/state/modules/oracleIrServerZoneSync.ts
// Cluster: queue X_VALUE_SELECTION for Oracle IR choose_number gaps
//   (Yusri "choose a number between 1 and 5").
// Public: queueChooseNumberPromptsFromOracleIRResult
// Called from applyOracleIRStepsOnServer; not part of the public API.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerResolvePlayers.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
} from '../oracleIrServerPromptResumeUtils.js';

export function queueChooseNumberPromptsFromOracleIRResult(
  ctx: GameContext,
  _state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx?: OracleIRExecutionContext;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queuedKeys = new Set<string>();

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    const moveMeta = (gap as any).metadata;
    if (String(gap.stepKind || '') === 'move_counters' && moveMeta?.counterMoveAmountChoice === true) {
      const moveStep = findSkippedOracleStep(result, gap);
      if (!moveStep || moveStep.kind !== 'move_counters') continue;
      const maxValue = Math.max(0, Math.floor(Number(moveMeta.maxValue) || 0));
      const counter = String(moveMeta.counter || '');
      const queueKey = `move_counters:${String(moveMeta.fromId)}:${String(moveMeta.toId)}:${counter}`;
      if (queuedKeys.has(queueKey)) continue;
      queuedKeys.add(queueKey);
      let answers: Record<string, number> = {};
      try {
        answers = JSON.parse(String(moveMeta.previousAnswers || '{}'));
      } catch {
        answers = {};
      }
      const chooser = params.controller;
      ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
        type: ResolutionStepType.X_VALUE_SELECTION,
        playerId: chooser,
        description: `${sourceName}: Choose how many ${counter} counters to move from ${String(moveMeta.fromName)} to ${String(moveMeta.toName)} (0 to ${maxValue}).`,
        mandatory: true,
        cancellable: false,
        resolutionTimeChoice: true,
        sourceId,
        sourceName,
        minValue: 0,
        maxValue,
        oracleIrChooseNumberChoice: true,
        oracleIrCounterMoveAmountChoice: {
          fromId: String(moveMeta.fromId || ''),
          toId: String(moveMeta.toId || ''),
          counter,
          answers,
        },
        oracleIrAnsweredGapRaws: [String(moveStep.raw || '').trim()].filter(Boolean),
        oracleIrChoiceStepJson: JSON.stringify([moveStep]),
        oracleIrControllerId: params.controller,
        oracleIrSourceId: sourceId,
        oracleIrSourceName: sourceName,
      } as any, result, params) as any);
      continue;
    }
    if (String(gap.stepKind || '') !== 'choose_number') continue;

    const step = findSkippedOracleStep(result, gap);
    if (!step || step.kind !== 'choose_number') continue;

    const minValue = Math.max(0, Math.floor(Number((step as { min?: number }).min ?? 0)));
    const maxValue = Math.max(minValue, Math.floor(Number((step as { max?: number }).max ?? minValue)));
    const chooser = resolvePlayers(_state, (step as any).who || { kind: 'you' }, {
      ...(params.irCtx || {}),
      controllerId: String(params.irCtx?.controllerId || params.controller),
    } as OracleIRExecutionContext)[0] || params.controller;
    const queueKey = `choose_number:${String((step as any).raw || '')}:${chooser}`;
    if (queuedKeys.has(queueKey)) continue;
    queuedKeys.add(queueKey);

    ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.X_VALUE_SELECTION,
      playerId: chooser,
      description: `${sourceName}: Choose a number between ${minValue} and ${maxValue}.`,
      mandatory: true,
      sourceId,
      sourceName,
      minValue,
      maxValue,
      oracleIrChooseNumberChoice: true,
      oracleIrChoiceStepJson: JSON.stringify([step]),
      oracleIrControllerId: params.controller,
      oracleIrSourceId: sourceId,
      oracleIrSourceName: sourceName,
    } as any, result, params) as any);
  }
}
