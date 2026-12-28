// server/src/state/modules/oracleIrServerPromptClaimedSteps.ts
// Shared claimed-step guard for the queue*PromptsFromOracleIRResult bridge chain.
// A skipped / deferred IR step is "claimed" once a pending resolution prompt already
// represents it (the prompt carries that step in oracleIrChoiceStepJson, or a dedicated
// KYNAIOS_CHOICE batch owns a land-from-hand step). Later fallback bridges (the generic
// optional "you may" OPTION_CHOICE bridge, the action-like residual bridge) consult this
// guard and skip the step instead of queueing a second overlapping prompt.
// Public: isOracleIrStepClaimedByQueuedPrompt, oracleIrPromptStepClaimKey.

import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import {
  isBothPlayersMayPutPermanentFromHandOracleStep,
  isControllerMayPutLandFromHandOracleStep,
  isEachPlayerMayPutLandFromHandOracleStep,
} from '../../../../rules-engine/src/oracleIRPerPlayerOptional.js';
import { ResolutionQueueManager, ResolutionStepType } from '../resolution/index.js';

export function oracleIrPromptStepClaimKey(step: unknown): string {
  const record = step as { kind?: unknown; raw?: unknown } | null | undefined;
  const kind = String(record?.kind || '').trim();
  const raw = String(record?.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
  if (!kind || !raw) return '';
  return kind + ':' + raw;
}

function pendingQueueSteps(gameId: string): any[] {
  const id = String(gameId || '').trim();
  if (!id || id === 'unknown') return [];
  const queue = ResolutionQueueManager.getQueue(id);
  return (queue?.steps || []).filter((step: any) => {
    const status = String(step?.status || '');
    return status !== 'completed' && status !== 'cancelled';
  });
}

function queuedPromptMatchesSource(queued: any, sourceId?: string, sourceName?: string): boolean {
  const queuedSourceId = String(queued?.oracleIrSourceId || queued?.sourceId || '').trim();
  const wantId = String(sourceId || '').trim();
  if (wantId && queuedSourceId) return queuedSourceId === wantId;
  const queuedName = String(queued?.oracleIrSourceName || queued?.sourceName || '').trim().toLowerCase();
  const wantName = String(sourceName || '').trim().toLowerCase();
  if (wantName && queuedName) return queuedName === wantName;
  return true;
}

function queuedChoiceSteps(queued: any): any[] {
  const json = String(queued?.oracleIrChoiceStepJson || '').trim();
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function isLandFromHandDedicatedPromptStep(step: OracleEffectStep): boolean {
  try {
    return isEachPlayerMayPutLandFromHandOracleStep(step)
      || isControllerMayPutLandFromHandOracleStep(step)
      || isBothPlayersMayPutPermanentFromHandOracleStep(step);
  } catch {
    return false;
  }
}

/**
 * True when a pending resolution prompt for the same source already represents this IR step.
 */
export function isOracleIrStepClaimedByQueuedPrompt(
  gameId: string,
  step: OracleEffectStep | null | undefined,
  params?: { sourceId?: string; sourceName?: string },
): boolean {
  if (!step) return false;
  const key = oracleIrPromptStepClaimKey(step);
  const landFromHand = isLandFromHandDedicatedPromptStep(step);
  if (!key && !landFromHand) return false;
  for (const queued of pendingQueueSteps(gameId)) {
    if (!queuedPromptMatchesSource(queued, params?.sourceId, params?.sourceName)) continue;
    if (key && queuedChoiceSteps(queued).some((choice) => oracleIrPromptStepClaimKey(choice) === key)) {
      return true;
    }
    if (landFromHand && String(queued?.type || '') === String(ResolutionStepType.KYNAIOS_CHOICE)) {
      return true;
    }
  }
  return false;
}
