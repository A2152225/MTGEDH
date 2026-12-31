/**
 * socket/resolution-handlers/resolutionTimeChoiceDefaultAnswer.ts
 *
 * Answers a resolution-time choice that timed out or stalled, instead of dropping it. Declines when
 * that is legal; otherwise uses the AI's existing choice builder, falling back to the first legal
 * options. The answer goes through the normal step handler, so its effects are recorded like any
 * other answer and a replay reproduces them.
 *
 * Public entry symbols: buildResolutionTimeChoiceDefault, answerResolutionTimeChoiceWithDefault.
 * Must not import resolution.ts.
 */
import type { Server } from "socket.io";
import { ResolutionQueueManager, ResolutionStepType, type ResolutionStep, type ResolutionStepResponse } from "../../state/resolution/index.js";
import { restoreEffectProgramRuntimeForPendingStep } from "../../state/effects/effectProgramReplayRestore.js";
import { maybeResumeDeferredOracleIrStackSpellOnGame } from "../../state/modules/oracleIrDeferredStackFinalize.js";
import { debugWarn } from "../../utils/debug.js";
import { broadcastGame, emitToPlayer } from "../util.js";
import { buildAiCostAndExploreStepResponse } from "./aiCostAndExploreStepResponses.js";
import { buildAiSimpleChoiceStepResponse } from "./aiSimpleChoiceStepResponses.js";
import { buildAiZoneSelectionStepResponse } from "./aiZoneSelectionStepResponses.js";
import { isResolutionTimeOptionalChoice } from "./resolutionTimeOptionalChoice.js";
import {
  getResolutionTimeChoicePolicy, resolutionChoiceDeclineAnswer, resolutionChoiceOptionIds,
  resolutionChoiceSelectableCardIds,
} from "./resolutionTimeChoicePolicy.js";
import { handleStepResponse } from "./stepResponseHandlers.js";

function aiAnswer(game: any, step: any): ResolutionStepResponse | null {
  try {
    if (step.type === ResolutionStepType.LIBRARY_SEARCH) return buildAiZoneSelectionStepResponse(game, step);
    if (step.type === ResolutionStepType.MODE_SELECTION) return buildAiCostAndExploreStepResponse(game, step);
    return buildAiSimpleChoiceStepResponse(game, step);
  } catch (err) {
    debugWarn(1, '[Resolution] No AI default for resolution choice:', err);
    return null;
  }
}

export function buildResolutionTimeChoiceDefault(game: any, step: ResolutionStep): ResolutionStepResponse | null {
  const s = step as any;
  const base = { stepId: step.id, playerId: step.playerId, cancelled: false, timestamp: Date.now() };
  if (isResolutionTimeOptionalChoice(step)) return { ...base, selections: [] } as ResolutionStepResponse;
  const policy = getResolutionTimeChoicePolicy(step);
  if (!policy) return null;
  if (policy.canDecline) return { ...base, ...resolutionChoiceDeclineAnswer(s, policy) } as ResolutionStepResponse;

  const search = s.type === ResolutionStepType.LIBRARY_SEARCH;
  const min = Math.max(1, Number((search ? policy.minSelections : s.type === ResolutionStepType.MODE_SELECTION ? s.minModes : s.minSelections) ?? 1) || 1);
  const legal = search ? resolutionChoiceSelectableCardIds(s) : resolutionChoiceOptionIds(s);
  const ai = aiAnswer(game, search ? { ...s, minSelections: min } : s);
  if (ai && !ai.cancelled) {
    const picked = (Array.isArray(ai.selections) ? ai.selections : [ai.selections]).map(String);
    if (picked.length >= min && picked.every((id) => legal.includes(id))) return { ...ai, ...base } as ResolutionStepResponse;
  }
  const selections = legal.slice(0, min);
  const split = search && (s.splitDestination === true || String(s.destination || '').toLowerCase() === 'split');
  if (split) {
    const toBattlefield = Math.max(0, Number(s.toBattlefield) || 0);
    return { ...base, selections, splitAssignments: { toBattlefield: selections.slice(0, toBattlefield), toHand: selections.slice(toBattlefield) } } as ResolutionStepResponse;
  }
  return { ...base, selections } as ResolutionStepResponse;
}

/** Completes the step with its default. Resolves false when the step was left pending. */
export async function answerResolutionTimeChoiceWithDefault(io: Server, game: any, gameId: string, step: ResolutionStep, reason: string): Promise<boolean> {
  const response = buildResolutionTimeChoiceDefault(game, step);
  if (!response) return false;
  if ((step as any).effectProgramPrompt === true) restoreEffectProgramRuntimeForPendingStep(game, gameId, step);
  const completed = ResolutionQueueManager.completeStep(gameId, step.id, response);
  if (!completed) return false;
  emitToPlayer(io, String(step.playerId), 'resolutionStepCompleted', { gameId, stepId: step.id, success: true, reason });
  try {
    await handleStepResponse(io, game, gameId, completed as ResolutionStep, response);
    maybeResumeDeferredOracleIrStackSpellOnGame(game, gameId);
  } catch (err) {
    debugWarn(1, '[Resolution] Applying the default resolution choice failed:', err);
  }
  broadcastGame(io, game, gameId);
  return true;
}
