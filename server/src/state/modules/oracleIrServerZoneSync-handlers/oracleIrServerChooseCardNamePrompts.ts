// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerChooseCardNamePrompts.ts
// Origin parent: oracleIrServerConnivePlayerChoicePrompts.ts (queuePlayerChoicePromptsFromOracleIRResult).
//
// A triggered or activated "choose a [land] card name" step (Petrified Hamlet's "When this land enters, choose a
// land card name") the executor deferred as a player choice: open the existing CARD_NAME_CHOICE prompt for the
// source permanent, like the "As ~ enters, choose a card name" path. Answering stores chosenCardName on the
// permanent (read by its "with the chosen name" statics) and drops the deferral gap via oracleIrAnsweredGapRaws.
// The CARD_NAME_CHOICE answer does not resume later IR steps, so only a choice that ends the effect is bridged.
//
// Public entry symbols: queueChooseCardNamePromptsFromOracleIRResult

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { reportHookFailure } from '../../../../../shared/src/hookFailureReporter.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { listLocalCardNamesForChoiceSyncIfReady, parseCardNameChoiceCriteriaFromOracleText } from '../../../services/localCardLookup.js';
import { attachOracleIrResumeMetadata, findSkippedOracleStep, isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerResolvePlayers.js';
import type { OracleIRExecutionContext } from '../../../../../rules-engine/src/oracleIRExecutor.js';

function hasQueuedNameChoice(gameId: string, permanentId: string): boolean {
  const steps = ((ResolutionQueueManager.getQueue(gameId) as any)?.steps || []) as any[];
  return steps.some((step) => String(step?.type || '') === ResolutionStepType.CARD_NAME_CHOICE
    && String(step?.permanentId || step?.sourceId || '') === permanentId);
}

/** Queue CARD_NAME_CHOICE prompts for deferred choose_card_name steps whose source permanent is on the battlefield. */
export function queueChooseCardNamePromptsFromOracleIRResult(
  gameId: string,
  state: any,
  result: OracleIRExecutionResult,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
): void {
  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap) || String(gap.stepKind || '') !== 'choose_card_name') continue;
    const step = findSkippedOracleStep(result, gap) as { kind?: string; raw?: string; who?: any } | undefined;
    if (!step || step.kind !== 'choose_card_name') continue;
    const targetedWho = Boolean(step.who && step.who.kind && step.who.kind !== 'you');
    const resumeLater = (result.pendingContinuationSteps || []).length > 0;
    const permanentId = String(params.sourceId || gap.sourceId || '').trim();
    const permanent = ((state?.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === permanentId);
    if (!targetedWho && !resumeLater && (!permanent || permanent.chosenCardName || hasQueuedNameChoice(gameId, permanentId))) continue;
    const raw = String(step.raw || '').trim();
    const criteria = parseCardNameChoiceCriteriaFromOracleText(raw);
    let candidateNames: string[] | undefined;
    try {
      candidateNames = listLocalCardNamesForChoiceSyncIfReady(criteria);
    } catch (error) {
      reportHookFailure('oracleIr.chooseCardNamePrompt.candidates', error, { source: 'oracleIrServerChooseCardNamePrompts', cardName: params.sourceName });
    }
    const chooser = targetedWho
      ? (resolvePlayers(state, step.who, { controllerId: params.controller } as OracleIRExecutionContext)[0] || params.controller)
      : params.controller;
    const label = criteria.restrictionText === 'card' ? 'card name' : criteria.restrictionText + ' name';
    ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.CARD_NAME_CHOICE,
      playerId: chooser,
      description: params.sourceName + ': ' + raw,
      mandatory: true,
      sourceId: permanentId,
      sourceName: params.sourceName,
      ...(permanent ? { permanentId } : {}),
      reason: 'Choose a ' + label + ' for ' + params.sourceName,
      restrictionText: criteria.restrictionText,
      ...(candidateNames && candidateNames.length > 0 ? { candidateNames } : {}),
      oracleIrAnsweredGapRaws: [raw].filter(Boolean),
      oracleIrSourceId: permanentId,
      oracleIrSourceName: params.sourceName,
      ...((targetedWho || resumeLater) ? {
        oracleIrChoiceStepJson: JSON.stringify([step]),
        oracleIrControllerId: params.controller,
        oracleIrChooseCardNameResume: true,
      } : {}),
    } as any, result, { controller: params.controller, sourceName: params.sourceName, sourceId: params.sourceId }) as any);
  }
}
