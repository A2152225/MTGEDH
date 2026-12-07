// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerChooseDieResultPrompts.ts
// "Roll N dS and choose one result": the executor stamps state.pendingChooseDieResult and
// skips with player_choice_required. This queues an OPTION_CHOICE for each face, then
// resumes the original steps with the rolled faces and the chosen index so "that result"
// / "the other result" can resolve without re-rolling.
// Public: queueChooseDieResultPromptFromOracleIRResult, applyChooseDieResultChoiceFromResolution.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext, OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { extractWarpWorldChoiceId } from './oracleIrServerWarpWorldChoicePrompts.js';

export function queueChooseDieResultPromptFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
    steps?: readonly OracleEffectStep[];
  },
): void {
  const pending = state?.pendingChooseDieResult;
  const results = Array.isArray(pending?.results) ? pending.results.map((value: unknown) => Number(value)).filter((value: number) => Number.isFinite(value)) : [];
  if (results.length < 2) return;
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;
  const queue = ResolutionQueueManager.getQueue(gameId);
  if ((queue?.steps || []).some((step: any) => step?.chooseDieResultChoice === true)) return;
  const abilitySteps = Array.isArray(params.steps) && params.steps.length > 0
    ? params.steps
    : ((result as any).steps || []);
  if (!Array.isArray(abilitySteps) || abilitySteps.length === 0) return;
  const playerId = String(pending.playerId || params.controller || '').trim() as PlayerID;
  const sourceName = String(pending.sourceName || params.sourceName || 'Ability').trim() || 'Ability';
  const sides = Number(pending.sides) || 6;
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId,
    mandatory: true,
    sourceId: params.sourceId,
    sourceName,
    description: `${sourceName}: Choose one result (${results.join(', ')}).`,
    minSelections: 1,
    maxSelections: 1,
    chooseDieResultChoice: true,
    oracleIrChoiceStepJson: JSON.stringify(abilitySteps),
    oracleIrDieResultsJson: JSON.stringify(results),
    oracleIrControllerId: playerId,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: sourceName,
    options: results.map((value: number, index: number) => ({
      id: String(index),
      label: String(value),
      description: `d${sides} result ${value}`,
    })),
  } as any);
}

type ResumeFn = (ctx: GameContext, params: any) => OracleIRExecutionResult | null;

/** undefined = not a choose-die-result step; otherwise the resumed result. */
export function applyChooseDieResultChoiceFromResolution(
  ctx: GameContext,
  step: any,
  response: { readonly selections?: unknown },
  resume: ResumeFn,
): OracleIRExecutionResult | null | undefined {
  if (step?.chooseDieResultChoice !== true) return undefined;
  const state: any = (ctx as any).state;
  if (state) delete state.pendingChooseDieResult;
  let results: number[] = [];
  try { results = JSON.parse(String(step.oracleIrDieResultsJson || '[]')); } catch { results = []; }
  results = results.map((value) => Number(value)).filter((value) => Number.isFinite(value));
  const choice = extractWarpWorldChoiceId(response.selections);
  const index = Number(choice);
  const chosenIndex = Number.isInteger(index) && index >= 0 && index < results.length ? index : 0;
  let steps: OracleEffectStep[] = [];
  try { steps = JSON.parse(String(step.oracleIrChoiceStepJson || '[]')); } catch { steps = []; }
  const empty = { state, log: [], appliedSteps: [], skippedSteps: [], automationGaps: [], pendingOptionalSteps: [] } as any;
  if (!Array.isArray(steps) || steps.length === 0 || results.length === 0) return empty;
  return resume(ctx, {
    controller: String(step.oracleIrControllerId || step.playerId || '').trim() as PlayerID,
    sourceId: String(step.oracleIrSourceId || step.sourceId || '').trim() || undefined,
    sourceName: String(step.oracleIrSourceName || step.sourceName || '').trim() || undefined,
    steps,
    selectorContext: {
      dieRollResults: results,
      chosenDieRollIndex: chosenIndex,
    },
  }) || empty;
}
