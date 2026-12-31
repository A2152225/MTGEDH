// Extracted from oracleIrServerZoneSync.ts (file-size split, no behavior change).
// Resume of pending Oracle IR steps after a resolution choice, and pending compound resumes.

import type { OracleIRExecutionResult } from '../../../../rules-engine/src/oracleIRExecutor.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import type { PlayerID } from '../../../../shared/src/index.js';
import { ResolutionStepType } from '../resolution/index.js';
import { resumeCounterTargetSpellId } from './oracleIrServerPromptResumeUtils.js';
import { clearOracleIrPendingCompoundResumeOnState } from './oracleIrTransitionPipeline.js';
import type { GameContext } from '../context.js';
import { hasPendingWarpWorldOracleIrPrompt } from './oracleIrServerZoneSync-handlers/oracleIrServerWarpWorldChoicePrompts.js';
import { maybeFlushChaosResolutionZoneTriggersIfIdle } from './oracleIrChaosResolutionTriggerHold.js';
import {
  extractOracleIrSelectionIds,
  resumeOracleIRRemainingStepsFromResolution,
} from './oracleIrServerZoneSync-handlers/oracleIrServerResumeAndChoiceApply.js';
function buildOracleIrResumeContextFromResolutionStep(step: any): {
  chosenObjectIds?: string[];
  selectorContext?: Record<string, unknown>;
  voteChoiceCounts?: Record<string, number>;
  winningVoteChoice?: string | null;
} {
  const voteCountsRaw = step?.oracleIrVoteChoiceCounts;
  if (voteCountsRaw && typeof voteCountsRaw === 'object') {
    const voteChoiceCounts = Object.fromEntries(
      Object.entries(voteCountsRaw)
        .map(([choice, count]) => [String(choice || '').trim().toLowerCase(), Number(count) || 0])
        .filter(([choice]) => Boolean(choice)),
    );
    const winningRaw = step?.oracleIrWinningVoteChoice;
    const winningVoteChoice =
      winningRaw === null
        ? null
        : typeof winningRaw === 'string'
          ? winningRaw
          : undefined;
    return {
      voteChoiceCounts,
      ...(typeof winningVoteChoice !== 'undefined' ? { winningVoteChoice } : {}),
    };
  }

  const selectionIds = extractOracleIrSelectionIds(step?.response?.selections);
  const answeredDiscard =
    step?.type === ResolutionStepType.DISCARD_SELECTION
    || step?.anyNumberDiscard === true
    || Object.prototype.hasOwnProperty.call(step || {}, 'minDiscardCount');
  if (answeredDiscard && step?.response) {
    return {
      chosenObjectIds: selectionIds,
      selectorContext: {
        chosenObjectIds: selectionIds,
        discardSelectionAnswered: true,
      },
    };
  }
  if (selectionIds.length === 0) {
    // An answered optional sacrifice with no selection is a decline; "each opponent who doesn't" reads it.
    try {
      const choiceSteps = JSON.parse(String(step?.oracleIrChoiceStepJson || '[]'));
      if (step?.response && Array.isArray(choiceSteps) && choiceSteps[0]?.kind === 'sacrifice' && choiceSteps[0]?.optional === true) {
        return { selectorContext: { chosenObjectIds: [], optionalSacrificeDeclined: true } };
      }
    } catch { /* fall through */ }
    return {};
  }

  const playerChoiceKind = String(step?.oracleIrPlayerChoiceKind || '').trim();
  if (playerChoiceKind === 'odd_even') {
    const normalized = selectionIds[0]!.toLowerCase();
    if (normalized === 'odd' || normalized === 'even') {
      return { selectorContext: { chosenOddEven: normalized } };
    }
  }
  if (playerChoiceKind === 'letter') {
    return { selectorContext: { chosenLetter: selectionIds[0]!.slice(0, 1) } };
  }
  if (playerChoiceKind === 'chosen_card_type') {
    return { selectorContext: { chosenCardType: selectionIds[0]!.toLowerCase() } };
  }
  if (playerChoiceKind === 'chosen_keyword') {
    return { selectorContext: { chosenKeyword: selectionIds[0]!.toLowerCase() } };
  }

  const preservedIds = Array.isArray(step?.oracleIrPreserveChosenObjectIds)
    ? (step.oracleIrPreserveChosenObjectIds as unknown[]).map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const mergedIds = preservedIds.length > 0
    ? [...new Set([...preservedIds, ...selectionIds])]
    : selectionIds;
  return { chosenObjectIds: mergedIds };
}

export function maybeResumeOracleIRStepsAfterResolution(
  ctx: GameContext,
  step: any,
): OracleIRExecutionResult | null {
  try {
    const gameId = String((ctx as any).gameId || '').trim();
    if (gameId && gameId !== 'unknown' && hasPendingWarpWorldOracleIrPrompt(gameId, step?.id)) {
      return null;
    }
    if (String(step?.oracleIrWarpWorldChoice || '').trim()) {
      try {
        const parsed = JSON.parse(String(step?.oracleIrChoiceStepJson || '[]'));
        if (Array.isArray(parsed) && parsed.length > 1) return null;
      } catch {
        // fall through to resumeJson
      }
    }

    const resumeJson = String(step?.oracleIrResumeStepsJson || '').trim();
    if (!resumeJson) {
      return null;
    }

    let remainingSteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(resumeJson);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return null;
      }
      remainingSteps = parsed as OracleEffectStep[];
    } catch {
      return null;
    }

    const resumeContext = buildOracleIrResumeContextFromResolutionStep(step);
    let lastMovedCards: unknown[] | undefined;
    try {
      const parsedMoved = JSON.parse(String(step?.oracleIrLastMovedCardsJson || '[]'));
      if (Array.isArray(parsedMoved) && parsedMoved.length > 0) lastMovedCards = parsedMoved;
    } catch {
      lastMovedCards = undefined;
    }
    // A paid "may" prompt carries the card the ability looked at ("put it into ..."); its option ids are not objects.
    const antecedentIds = Array.isArray(step?.oracleIrAntecedentCardIds)
      ? (step.oracleIrAntecedentCardIds as unknown[]).map((id) => String(id || '').trim()).filter(Boolean)
      : [];

    const sourceObjectType = step?.oracleIrSourceObjectType === 'spell' || step?.oracleIrSourceObjectType === 'ability'
      ? step.oracleIrSourceObjectType
      : undefined;
    const alternateCostPaid = step?.oracleIrAlternateCostPaid === true || step?.oracleIrAlternateCostPaid === false
      ? step.oracleIrAlternateCostPaid
      : undefined;
    const paidAlternateCostRaw = String(step?.oracleIrPaidAlternateCostRaw || '').trim();
    return resumeOracleIRRemainingStepsFromResolution(ctx, {
      controller: String(step?.oracleIrControllerId || step?.playerId || '').trim() as PlayerID,
      sourceId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
      sourceName: String(step?.oracleIrSourceName || step?.sourceName || '').trim() || undefined,
      ...(sourceObjectType ? { sourceObjectType } : {}),
      ...(typeof alternateCostPaid === 'boolean' ? { alternateCostPaid } : {}),
      ...(paidAlternateCostRaw ? { paidAlternateCostRaw } : {}),
      steps: remainingSteps,
      ...(String(step?.oracleIrTargetPlayerId || '').trim()
        ? { targetPlayerId: String(step.oracleIrTargetPlayerId).trim() as PlayerID }
        : {}),
      targetSpellId: resumeCounterTargetSpellId((ctx as any).state, step, remainingSteps),
      ...(String(step?.oracleIrTargetPermanentId || '').trim()
        ? { targetPermanentId: String(step.oracleIrTargetPermanentId).trim() }
        : {}),
      ...(antecedentIds.length > 0
        ? { chosenObjectIds: antecedentIds }
        : resumeContext.chosenObjectIds ? { chosenObjectIds: resumeContext.chosenObjectIds } : {}),
      ...((resumeContext.selectorContext || (step?.oracleIrResumeSelectorContext && typeof step.oracleIrResumeSelectorContext === 'object'))
        ? {
            selectorContext: {
              ...(step?.oracleIrResumeSelectorContext && typeof step.oracleIrResumeSelectorContext === 'object'
                ? (step.oracleIrResumeSelectorContext as Record<string, unknown>)
                : {}),
              ...(resumeContext.selectorContext || {}),
            },
          }
        : {}),
      ...(resumeContext.voteChoiceCounts ? { voteChoiceCounts: resumeContext.voteChoiceCounts } : {}),
      ...(typeof resumeContext.winningVoteChoice !== 'undefined'
        ? { winningVoteChoice: resumeContext.winningVoteChoice }
        : {}),
      ...(Number.isFinite(Number(step?.oracleIrXValue))
        ? { xValue: Number(step.oracleIrXValue) }
        : {}),
      ...(Number.isFinite(Number(step?.oracleIrReferenceAmount))
        ? { referenceAmount: Math.max(0, Math.floor(Number(step.oracleIrReferenceAmount))) }
        : {}),
      ...(lastMovedCards ? { lastMovedCards } : {}),
      triggerItem: String(step?.copyTriggeredAbilityTriggeringStackItemId || '').trim()
        ? {
            id: String(step?.copyTriggeredAbilityTriggerStackItemId || '').trim() || undefined,
            permanentId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
            source: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
            triggeringStackItemId: String(step?.copyTriggeredAbilityTriggeringStackItemId || '').trim(),
            effectData: {
              triggeringStackItemId: String(step?.copyTriggeredAbilityTriggeringStackItemId || '').trim(),
            },
          }
        : undefined,
    });
  } finally {
    processPendingOracleIrCompoundResumeOnContext(ctx);
    maybeFlushChaosResolutionZoneTriggersIfIdle(ctx);
  }
}

export function resumeOracleIrPendingCompoundStepsFromState(
  ctx: GameContext,
): OracleIRExecutionResult | null {
  const state = (ctx as any).state;
  const resumeJson = String(state?.oracleIrPendingResumeStepsJson || '').trim();
  if (!resumeJson) return null;

  let remainingSteps: OracleEffectStep[] = [];
  try {
    const parsed = JSON.parse(resumeJson);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      clearOracleIrPendingCompoundResumeOnState(state);
      return null;
    }
    remainingSteps = parsed as OracleEffectStep[];
  } catch {
    return null;
  }

  const controller = String(
    state?.oracleIrPendingResumeControllerId || '',
  ).trim() as PlayerID;
  if (!controller) return null;

  const sourceId = String(state?.oracleIrPendingResumeSourceId || '').trim() || undefined;
  const sourceName = String(state?.oracleIrPendingResumeSourceName || '').trim() || undefined;

  // Consume before apply so nested persist can write a fresh halt leftover.
  const resumeSnapshot = {
    oracleIrPendingResumeStepsJson: state.oracleIrPendingResumeStepsJson,
    oracleIrPendingResumeControllerId: state.oracleIrPendingResumeControllerId,
    oracleIrPendingResumeSourceId: state.oracleIrPendingResumeSourceId,
    oracleIrPendingResumeSourceName: state.oracleIrPendingResumeSourceName,
  };
  clearOracleIrPendingCompoundResumeOnState(state);
  try {
    return resumeOracleIRRemainingStepsFromResolution(ctx, {
      controller,
      sourceId,
      sourceName,
      steps: remainingSteps,
    });
  } catch (err) {
    if (!String(state.oracleIrPendingResumeStepsJson || '').trim()) {
      Object.assign(state, resumeSnapshot);
    }
    throw err;
  }
}

export function processPendingOracleIrCompoundResumeOnContext(
  ctx: GameContext,
): OracleIRExecutionResult | null {
  if ((ctx as any).isReplaying) return null;
  const state = (ctx as any).state;
  if (!state || typeof state !== 'object') return null;
  if (!String(state.oracleIrPendingResumeStepsJson || '').trim()) return null;
  return resumeOracleIrPendingCompoundStepsFromState(ctx);
}
