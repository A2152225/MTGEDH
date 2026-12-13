// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerUnlessActionCostPrompts.ts
// Origin parent: oracleIrServerConnivePlayerChoicePrompts.ts (queuePlayerChoicePromptsFromOracleIRResult).
//
// "When this enters, sacrifice it unless you <action cost>" (return a land, discard, sacrifice another,
// tap an untapped permanent, exile, return from graveyard): the executor defers the conditional as a
// player choice only when the cost is payable (an unpayable cost sacrifices directly). Queue the existing
// OPTION_CHOICE pay-vs-sacrifice prompt; unlessActionCostChoiceHandler applies the answer.
//
// Public entry symbols: queueUnlessActionCostPromptsFromOracleIRResult

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { describeUnlessActionCost, type UnlessActionCost } from '../../../../../rules-engine/src/oracleIRExecutorUnlessActionCost.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';

function hasQueuedUnlessActionCostChoice(gameId: string, permanentId: string): boolean {
  const steps = ((ResolutionQueueManager.getQueue(gameId) as any)?.steps || []) as any[];
  return steps.some((step) => (step?.unlessActionCostChoice === true || step?.unlessActionCostSelection === true)
    && String(step?.permanentId || '') === permanentId);
}

function parseCost(raw: unknown): UnlessActionCost | null {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed && typeof parsed === 'object' && parsed.verb ? parsed as UnlessActionCost : null;
  } catch {
    return null;
  }
}

function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** Queue pay-vs-sacrifice OPTION_CHOICE prompts for deferred self-sacrifice "unless you <action>" steps. */
export function queueUnlessActionCostPromptsFromOracleIRResult(
  gameId: string,
  state: any,
  result: OracleIRExecutionResult,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
): void {
  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    const metadata = ((gap as any).metadata || {}) as Record<string, unknown>;
    const cost = parseCost(metadata.unlessActionCostJson);
    if (!cost) continue;
    const permanentId = String(metadata.unlessActionCostSourceId || params.sourceId || (gap as any).sourceId || '').trim();
    const permanent = ((state?.battlefield || []) as any[]).find((perm) => String(perm?.id || '') === permanentId);
    if (!permanent || hasQueuedUnlessActionCostChoice(gameId, permanentId)) continue;
    const sourceName = String(permanent?.card?.name || params.sourceName || 'Permanent');
    const costText = describeUnlessActionCost(cost);
    const raw = String((gap as any).raw || '').trim();
    const declineStepsJson = String(metadata.unlessActionCostDeclineStepsJson || '');
    const declineRaw = String(metadata.unlessActionCostDeclineRaw || '').replace(/\.$/, '').trim();
    const declineLabel = declineStepsJson ? "Don't: " + (declineRaw || 'decline') : 'Sacrifice ' + sourceName;
    ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.OPTION_CHOICE,
      playerId: params.controller,
      description: declineStepsJson
        ? sourceName + ': you may ' + costText + ". If you don't, " + (declineRaw || 'the effect happens') + '.'
        : sourceName + ': sacrifice it unless you ' + costText + '.',
      mandatory: true,
      sourceId: permanentId,
      sourceName,
      permanentId,
      options: [
        { id: 'pay_cost', label: capitalize(costText), description: 'Keep ' + sourceName + ': ' + costText },
        { id: 'sacrifice', label: declineLabel, description: declineLabel },
      ],
      minSelections: 1,
      maxSelections: 1,
      unlessActionCostChoice: true,
      unlessActionCost: cost,
      ...(declineStepsJson ? { unlessActionCostDeclineStepsJson: declineStepsJson, unlessActionCostDeclineRaw: declineRaw } : {}),
      oracleIrAnsweredGapRaws: [raw].filter(Boolean),
      oracleIrSourceId: permanentId,
      oracleIrSourceName: sourceName,
    } as any);
  }
}
