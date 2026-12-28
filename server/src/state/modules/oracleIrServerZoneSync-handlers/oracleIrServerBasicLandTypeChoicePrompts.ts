// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerBasicLandTypeChoicePrompts.ts
// Origin parent: oracleIrServerChoiceFamilyPrompts.ts (queueChoiceFamilyPromptsFromOracleIRResult).
//
// "Target land becomes the basic land type of your choice [until end of turn]" (Reef Shaman, Sea Snidd, Mystic
// Compass, Tideshaper Mystic, Dream Thrush ...): set_basic_land_type with landType 'choice' halts as player_choice.
// Queue an OPTION_CHOICE of the five basic land types; the answer resumes the same step (plus any continuation)
// with selectorContext.chosenBasicLandType (oracleIrPlayerChoiceKind 'chosen_basic_land_type' in
// maybeApplyOracleIrChoiceStepFromResolution) and the original target re-bound through oracleIrTargetPermanentId.
//
// Public entry symbols: queueBasicLandTypeChoicePromptsFromOracleIRResult, BASIC_LAND_TYPE_CHOICE_KIND

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { isOracleIrPlayerChoiceGap } from '../oracleIrServerPromptResumeUtils.js';

export const BASIC_LAND_TYPE_CHOICE_KIND = 'chosen_basic_land_type';

const BASIC_LAND_TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] as const;

function choiceSteps(result: OracleIRExecutionResult, step: OracleEffectStep): OracleEffectStep[] {
  const raw = String((step as { raw?: string }).raw || '').trim();
  const tail = Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : [];
  const head = tail[0] as { kind?: string; raw?: string } | undefined;
  if (head && head.kind === step.kind && String(head.raw || '').trim() === raw) return [...tail];
  return [step, ...tail];
}

export function queueBasicLandTypeChoicePromptsFromOracleIRResult(
  ctx: GameContext,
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
  const controller = String(params.controller || '').trim();
  if (!controller) return;
  const sourceId = String(params.sourceId || params.irCtx?.sourceId || '').trim();
  const sourceName = String(params.sourceName || params.irCtx?.sourceName || 'Ability').trim() || 'Ability';
  const targetPermanentId = String(
    params.irCtx?.targetPermanentId || params.irCtx?.selectorContext?.targetPermanentId || '',
  ).trim();

  const queued = new Set<string>();
  for (const gap of result.automationGaps || []) {
    const stepKind = String(gap.stepKind || '');
    if (!isOracleIrPlayerChoiceGap(gap) || (stepKind !== 'set_basic_land_type' && stepKind !== 'choose_basic_land_type')) continue;
    const raw = String(gap.raw || '').trim();
    if (!raw || queued.has(raw)) continue;
    const step = (result.skippedSteps || []).find(
      (candidate) => candidate.kind === stepKind && String((candidate as { raw?: string }).raw || '').trim() === raw,
    ) as OracleEffectStep | undefined;
    if (!step) continue;
    if (stepKind === 'set_basic_land_type' && (step as { landType?: string }).landType !== 'choice') continue;
    queued.add(raw);
    const existingQueue = ResolutionQueueManager.getQueue(gameId);
    if (Array.isArray(existingQueue?.steps)) {
      for (let i = existingQueue.steps.length - 1; i >= 0; i--) {
        const cand = existingQueue.steps[i] as any;
        if (
          cand?.type === ResolutionStepType.BASIC_LAND_TYPE_CHOICE
          && !cand?.oracleIrChoiceStepJson
          && (!sourceId || String(cand?.sourceId || '') === sourceId)
        ) {
          existingQueue.steps.splice(i, 1);
        }
      }
    }
    ResolutionQueueManager.addStep(gameId, {
      type: ResolutionStepType.OPTION_CHOICE,
      playerId: controller as PlayerID,
      description: sourceName + ': Choose a basic land type.',
      mandatory: true,
      sourceId: sourceId || undefined,
      sourceName,
      oracleIrSourceId: sourceId || undefined,
      oracleIrSourceName: sourceName,
      oracleIrControllerId: controller,
      options: BASIC_LAND_TYPES.map((landType) => ({ id: landType.toLowerCase(), label: landType })),
      minSelections: 1,
      maxSelections: 1,
      oracleIrChoiceStepJson: JSON.stringify(choiceSteps(result, step)),
      oracleIrPlayerChoiceKind: BASIC_LAND_TYPE_CHOICE_KIND,
      oracleIrAnsweredGapRaws: [raw],
      ...(targetPermanentId ? { oracleIrTargetPermanentId: targetPermanentId } : {}),
    } as any);
  }
}
