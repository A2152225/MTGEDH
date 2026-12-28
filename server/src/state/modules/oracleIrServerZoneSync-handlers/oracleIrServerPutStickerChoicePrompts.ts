// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerPutStickerChoicePrompts.ts
// Origin parent: oracleIrServerChoiceFamilyPrompts.ts (queueChoiceFamilyPromptsFromOracleIRResult).
//
// "Put a sticker on a nonland permanent you own" (Prize Wall, Finishing Move, Tusk and Whiskers) /
// "Put a sticker on a creature you own that entered this turn" (Park Bleater):
// put_sticker halts as player_choice_required when no deterministic target is bound. Queue a
// TARGET_SELECTION over eligible permanents owned by the controller and resume the step with
// chosenObjectIds so applyPutStickerStep attaches the sticker and clears the deferral gap.
//
// Public entry symbols: queuePutStickerChoicePromptsFromOracleIRResult

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
} from '../oracleIrServerPromptResumeUtils.js';

function choiceSteps(result: OracleIRExecutionResult, step: OracleEffectStep): OracleEffectStep[] {
  const raw = String((step as { raw?: string }).raw || '').trim();
  const tail = Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : [];
  const head = tail[0] as { kind?: string; raw?: string } | undefined;
  if (head && head.kind === step.kind && String(head.raw || '').trim() === raw) return [...tail];
  return [step, ...tail];
}

function permanentEnteredThisTurn(permanent: any, state: any): boolean {
  if (permanent?.enteredThisTurn === true || permanent?.enteredBattlefieldThisTurn === true) return true;
  const currentTurn = Number(state?.turnNumber ?? state?.turn ?? 0);
  const enteredTurn = Number(permanent?.enteredTurn ?? permanent?.turnEntered ?? NaN);
  if (currentTurn > 0 && Number.isFinite(enteredTurn)) {
    return enteredTurn === currentTurn;
  }
  return permanent?.summoningSickness === true;
}

function matchesPutStickerTarget(permanent: any, targetTextLower: string, controller: string, state: any): boolean {
  if (!permanent) return false;
  const owner = String(permanent?.owner || permanent?.ownerId || permanent?.controller || '').trim();
  if (/\byou own\b/.test(targetTextLower) && owner !== controller) return false;
  const permController = String(permanent?.controller || owner).trim();
  if (/\byou control\b/.test(targetTextLower) && permController !== controller) return false;

  const typeLine = String(permanent?.card?.type_line || permanent?.type_line || '').toLowerCase();
  if (/\bnonland\b/.test(targetTextLower) && /\bland\b/.test(typeLine)) return false;
  if (/\bcreature\b/.test(targetTextLower) && !/\bcreature\b/.test(typeLine)) return false;
  if (/\bartifact\b/.test(targetTextLower) && !/\bartifact\b/.test(typeLine)) return false;
  if (/\benchantment\b/.test(targetTextLower) && !/\benchantment\b/.test(typeLine)) return false;
  if (/\bplaneswalker\b/.test(targetTextLower) && !/\bplaneswalker\b/.test(typeLine)) return false;
  if (/\bentered(?: the battlefield)? this turn\b/.test(targetTextLower) && !permanentEnteredThisTurn(permanent, state)) {
    return false;
  }
  return true;
}

export function queuePutStickerChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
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
  const sourceId = String(params.sourceId || params.irCtx?.sourceId || '').trim() || undefined;
  const sourceName = String(params.sourceName || params.irCtx?.sourceName || 'Ability').trim() || 'Ability';
  const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const queued = new Set<string>();

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap) || String(gap.stepKind || '') !== 'put_sticker') continue;
    const raw = String(gap.raw || '').trim();
    if (!raw || queued.has(raw)) continue;
    const step = findSkippedOracleStep(result, gap);
    if (!step || step.kind !== 'put_sticker') continue;

    const targetText = String((step.target as any)?.text || raw || 'a nonland permanent you own').trim();
    const targetTextLower = targetText.toLowerCase();
    const eligible = battlefield.filter((perm: any) =>
      matchesPutStickerTarget(perm, targetTextLower, controller, state),
    );
    if (eligible.length === 0) continue;

    queued.add(raw);
    const validTargets = eligible.map((perm: any) => {
      const id = String(perm?.id || '').trim();
      const card = perm?.card || {};
      return {
        id,
        label: String(card?.name || perm?.name || 'Permanent'),
        name: String(card?.name || perm?.name || 'Permanent'),
        description: String(card?.type_line || 'Permanent'),
        imageUrl: card?.image_uris?.small || card?.image_uris?.normal,
      };
    }).filter((entry: any) => Boolean(entry.id));

    if (validTargets.length === 0) continue;
    const isOptional = (step as { optional?: boolean }).optional === true || /\byou may\b/i.test(raw);
    ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.TARGET_SELECTION,
      playerId: controller as PlayerID,
      description: sourceName + ': Choose ' + targetText + ' to put a sticker on.',
      mandatory: !isOptional,
      sourceId,
      sourceName,
      validTargets,
      targetTypes: ['permanent'],
      minTargets: isOptional ? 0 : 1,
      maxTargets: 1,
      targetDescription: targetText,
      oracleIrChoiceStepJson: JSON.stringify(choiceSteps(result, step)),
      oracleIrAnsweredGapRaws: [raw],
      oracleIrControllerId: controller,
      oracleIrSourceId: sourceId,
      oracleIrSourceName: sourceName,
    } as any, result, params as any) as any);
  }
}
