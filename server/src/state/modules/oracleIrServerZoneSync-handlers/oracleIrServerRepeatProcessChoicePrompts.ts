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
  const repeatChoice = String((params.irCtx?.selectorContext as { repeatProcessChoice?: string } | undefined)?.repeatProcessChoice || '').trim().toLowerCase();
  if (repeatChoice === 'repeat' && ((result.appliedSteps || []).length === 0 || !canRepeatProcessWrapperContinue(ctx, _state, wrapper, params.controller))) {
    return;
  }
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

function readPlayerZoneLength(ctx: GameContext, state: any, playerId: PlayerID, zone: 'hand' | 'library'): number {
  const zoneArr = state?.zones?.[playerId]?.[zone];
  if (Array.isArray(zoneArr)) return zoneArr.length;
  if (zone === 'library') {
    const lib = (ctx as any)?.libraries?.get?.(playerId);
    if (Array.isArray(lib)) return lib.length;
  }
  const player = Array.isArray(state?.players)
    ? state.players.find((entry: any) => String(entry?.id || '') === String(playerId))
    : undefined;
  return Array.isArray(player?.[zone]) ? player[zone].length : 0;
}

function permanentMatchesRepeatSacrificeWhat(perm: any, whatText: string): boolean {
  const normalized = whatText.trim().toLowerCase();
  if (!normalized || /^(?:a |an |one )?permanent$/.test(normalized)) return true;
  if (/\bnontoken\b/.test(normalized) && Boolean(perm?.isToken)) return false;
  if (/\btoken\b/.test(normalized) && !/\bnontoken\b/.test(normalized) && !Boolean(perm?.isToken)) return false;
  const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
  if (/\bnonland\b/.test(normalized) && /\bland\b/.test(typeLine)) return false;
  const requiredTypes = ['creature', 'artifact', 'enchantment', 'planeswalker', 'land'].filter((t) =>
    new RegExp('\\b' + t + 's?\\b').test(normalized),
  );
  if (requiredTypes.length > 0 && !requiredTypes.some((t) => typeLine.includes(t))) return false;
  return true;
}

function canRepeatProcessWrapperContinue(
  ctx: GameContext,
  state: any,
  wrapper: Extract<OracleEffectStep, { kind: 'conditional' }>,
  controller: PlayerID,
): boolean {
  const inner = Array.isArray((wrapper as { steps?: readonly OracleEffectStep[] }).steps)
    ? (wrapper as { steps: readonly OracleEffectStep[] }).steps
    : [];
  const first = inner[0];
  if (!first) return false;
  const actorId = controller;
  if (first.kind === 'discard') {
    return readPlayerZoneLength(ctx, state, actorId, 'hand') > 0;
  }
  if (first.kind === 'sacrifice') {
    const whatText = String((first as { what?: { text?: string; raw?: string } }).what?.text
      || (first as { what?: { text?: string; raw?: string } }).what?.raw
      || '');
    const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
    return battlefield.some(
      (perm: any) => String(perm?.controller || '') === String(actorId) && permanentMatchesRepeatSacrificeWhat(perm, whatText),
    );
  }
  if (
    first.kind === 'exile_top'
    || first.kind === 'mill'
    || first.kind === 'draw'
    || (first.kind === 'move_zone' && String((first as { from?: string }).from || '') === 'library')
  ) {
    return readPlayerZoneLength(ctx, state, actorId, 'library') > 0;
  }
  if (first.kind === 'lose_life') {
    const life = Number(state?.life?.[actorId]
      ?? (Array.isArray(state?.players) ? state.players.find((p: any) => String(p?.id || '') === String(actorId))?.life : undefined)
      ?? 0);
    return life > 0;
  }
  return true;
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
