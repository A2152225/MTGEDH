/**
 * Origin parent: oracleIrServerUnlessPayChoicePrompts.ts
 * Cluster: queue unless-sacrifice / sacrifice-or-discard punisher prompts.
 * Public: queueUnlessSacrificeChoicePromptsFromOracleIRResult
 */

import type { PlayerID } from '../../../../../shared/src/index.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerUtils.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
} from '../oracleIrServerPromptResumeUtils.js';
import { createActionLikeBatch } from '../oracleIrActionLikeBatch.js';

function matchingSacrifices(state: any, playerId: string, whatText: string): any[] {
  const what = String(whatText || '').toLowerCase();
  return ((state?.battlefield || []) as any[]).filter((perm) => {
    if (String(perm?.controller || '').trim() !== playerId) return false;
    const typeLine = String(perm?.card?.type_line || perm?.type_line || '').toLowerCase();
    if (/\bnonland\b/.test(what) && /\bland\b/.test(typeLine)) return false;
    if (/\bnontoken\b/.test(what) && (perm?.isToken === true || perm?.card?.isToken === true)) return false;
    if (/\bplaneswalker\b/.test(what) && /\bplaneswalker\b/.test(typeLine)) return true;
    if (/\bland\b/.test(what) && !/\bnonland\b/.test(what)) return /\bland\b/.test(typeLine);
    if (/\bcreature\b/.test(what)) return /\bcreature\b/.test(typeLine);
    if (/\bartifact\b/.test(what)) return /\bartifact\b/.test(typeLine);
    if (/\benchantment\b/.test(what)) return /\benchantment\b/.test(typeLine);
    return true;
  });
}

function handSize(state: any, playerId: string): number {
  const fromZones = state?.zones?.[playerId]?.hand;
  if (Array.isArray(fromZones)) return fromZones.length;
  const player = ((state?.players || []) as any[]).find((entry) => String(entry?.id || '') === playerId);
  return Array.isArray(player?.hand) ? player.hand.length : 0;
}

export function queueUnlessSacrificeChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queuedKeys = new Set<string>();

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'unless_sacrifices') continue;
    const skippedStep = findSkippedOracleStep(result, gap);
    if (skippedStep?.kind !== 'unless_sacrifices') continue;
    const queueKey = `unless_sacrifices:${String(skippedStep.raw || '')}`;
    if (queuedKeys.has(queueKey)) continue;
    queuedKeys.add(queueKey);

    const players = resolvePlayers(state, (skippedStep as any).who, params.irCtx)
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    if (players.length === 0) continue;

    const what = String((skippedStep as any).what?.text || 'a permanent');
    const orDiscardAmount = Math.max(0, Number((skippedStep as any).orDiscardAmount || 0) | 0);
    const batchId = `${sourceId || sourceName}:unless_sac:${String(skippedStep.raw || '')}`;
    const resume = attachOracleIrResumeMetadata({} as Record<string, unknown>, result, params);
    const resumeSteps = [
      skippedStep,
      ...((Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : [])
        .filter((followUp) => followUp !== skippedStep)),
    ];
    createActionLikeBatch(state, {
      id: batchId,
      expectedPlayerIds: players,
      choices: {},
      resumeStepsJson: String(resume.oracleIrResumeStepsJson || '').trim() || undefined,
      choiceStepJson: JSON.stringify(resumeSteps),
      controllerId: String(params.controller),
      sourceId,
      sourceName,
    });

    for (const playerId of players) {
      const canSacrifice = matchingSacrifices(state, playerId, what).length > 0;
      const canDiscard = orDiscardAmount > 0 && handSize(state, playerId) >= orDiscardAmount;
      const options = [
        ...(canSacrifice ? [{ id: 'sacrifice', label: `Sacrifice ${what}`, description: `Sacrifice ${what}` }] : []),
        ...(canDiscard ? [{ id: 'discard', label: orDiscardAmount === 1 ? 'Discard a card' : `Discard ${orDiscardAmount} cards`, description: 'Discard instead' }] : []),
        { id: 'decline', label: 'Lose life', description: 'Decline and lose life' },
      ];
      ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
        type: ResolutionStepType.OPTION_CHOICE,
        playerId,
        description: `${sourceName}: ${String(skippedStep.raw || '').trim()}`,
        mandatory: true,
        sourceId,
        sourceName,
        options,
        minSelections: 1,
        maxSelections: 1,
        optionalPaymentPrompt: true,
        optionalPaymentPayChoiceId: 'sacrifice',
        optionalPaymentDeclineChoiceId: 'decline',
        oracleIrUnlessSacrificesChoice: true,
        oracleIrUnlessSacrificesStepsJson: JSON.stringify([
          skippedStep,
          ...((Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : [])
            .filter((followUp) => followUp !== skippedStep)),
        ]),
        oracleIrControllerId: params.controller,
        oracleIrSourceId: sourceId,
        oracleIrSourceName: sourceName,
        oracleIrActionLikeBatchId: batchId,
        oracleIrTargetPlayerId: playerId,
      } as any, result, params) as any);
    }
  }
}
