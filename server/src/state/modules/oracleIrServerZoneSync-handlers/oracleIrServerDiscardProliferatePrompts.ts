// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerDiscardProliferatePrompts.ts
// Origin parent: server/src/state/modules/oracleIrServerZoneSync.ts
// Cluster moved: queueDiscardChoicePromptsFromOracleIRResult and
//   queueProliferateChoicePromptsFromOracleIRResult.
// Public entry symbols: queueDiscardChoicePromptsFromOracleIRResult,
//   queueProliferateChoicePromptsFromOracleIRResult.
// Called from applyOracleIRStepsOnServer in the parent; not part of the public API.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerUtils.js';
import { cardMatchesLookChooseSelector } from '../../../../../rules-engine/src/oracleIRExecutorPlayerLookChooseSelector.js';
import { readPlayerZoneCards } from '../../../../../rules-engine/src/oracleIRExecutorPlayerZoneAccess.js';
import { collectDiscardSelectionOptionsForStep } from '../../../../../rules-engine/src/oracleIRExecutorPlayerStepHandlers.js';
import { getProliferateChoiceTargets } from '../../../../../rules-engine/src/oracleIRExecutorKeywordStepHandlers.js';
import type { GameContext } from '../../context.js';
import { reportHookFailure } from '../../../../../shared/src/hookFailureReporter.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import { getProliferateActionCount } from '../keywordActionRepetition.js';
import { appendQueuedResolutionPromptEvent } from '../resolutionPromptEvents.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
} from '../oracleIrServerPromptResumeUtils.js';

type MutableOracleIRExecutionResult = {
  -readonly [K in keyof OracleIRExecutionResult]: OracleIRExecutionResult[K];
};

function dropQueuedDiscardChoiceGaps(
  state: any,
  result: OracleIRExecutionResult,
  step: { kind?: string; raw?: string },
  ctx?: GameContext,
): void {
  const raw = String((step as any).raw || '').trim();
  const matches = (gap: any): boolean =>
    String(gap?.stepKind || '') === 'discard' && String(gap?.raw || '').trim() === raw;
  const mutable = result as MutableOracleIRExecutionResult;
  if (Array.isArray(mutable.automationGaps)) {
    const next = mutable.automationGaps.filter((gap: any) => !matches(gap));
    mutable.automationGaps.splice(0, mutable.automationGaps.length, ...next);
  }
  const holders = [state, (ctx as any)?.state, (result as any)?.state].filter(Boolean);
  const seen = new Set<any>();
  for (const holder of holders) {
    const list = holder.oracleAutomationGaps;
    if (!Array.isArray(list) || seen.has(list)) continue;
    seen.add(list);
    const next = list.filter((gap: any) => !matches(gap));
    list.splice(0, list.length, ...next);
    holder.oracleAutomationGaps = list;
  }
}

/** A mandatory "discard a card" stays recorded until the prompt is answered. Optional and "up to" / any-number discards are handled by the prompt itself and must not stick as gaps. */
function discardGapStaysUntilAnswered(step: { optional?: boolean; amount?: { kind?: string }; raw?: string }): boolean {
  if (step?.optional === true) return false;
  if (String(step?.amount?.kind || '') === 'any_number') return false;
  if (/\bdiscards?\s+up\s+to\b/i.test(String(step?.raw || ''))) return false;
  return true;
}

function pendingDiscardSelectionsForSource(
  gameId: string,
  playerId: string,
  sourceId: string | undefined,
  sourceName: string,
  raw: string,
): boolean {
  try {
    return ResolutionQueueManager.getStepsForPlayer(gameId, playerId).some((candidate) => {
      if (candidate.type !== ResolutionStepType.DISCARD_SELECTION) return false;
      const stepSource = String((candidate as any)?.sourceId || '');
      const stepName = String((candidate as any)?.sourceName || '');
      const desc = String((candidate as any)?.description || '');
      if (sourceId && stepSource === sourceId) return true;
      if (raw && desc.includes(raw)) return true;
      if (sourceName && stepName === sourceName) return true;
      return false;
    });
  } catch {
    return false;
  }
}

function dropDiscardChoiceGapsMatchingPendingPrompts(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: { controller: PlayerID; sourceId?: string; sourceName: string },
  keepRaws?: ReadonlySet<string>,
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const sourceName = String(params.sourceName || '').trim();
  const holders: any[] = [result, state, (ctx as any)?.state].filter(Boolean);
  const seen = new Set<any>();
  const gaps: any[] = [];
  for (const holder of holders) {
    for (const gap of (holder.automationGaps || holder.oracleAutomationGaps || [])) {
      if (seen.has(gap) || seen.has(gap?.id)) continue;
      if (gap?.id) seen.add(gap.id);
      seen.add(gap);
      gaps.push(gap);
    }
  }
  for (const gap of gaps) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'discard') continue;
    const raw = String(gap.raw || '').trim();
    if (keepRaws && keepRaws.has(raw)) continue;
    if (!pendingDiscardSelectionsForSource(gameId, params.controller, sourceId, sourceName, raw)
      && !pendingDiscardSelectionsForSource(gameId, params.controller, String(gap.sourceId || '').trim() || sourceId, String(gap.sourceName || sourceName), raw)) {
      continue;
    }
    dropQueuedDiscardChoiceGaps(state, result, { kind: 'discard', raw }, ctx);
  }
}

export function queueDiscardChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
  }
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return;
  const replaying = (ctx as any).isReplaying === true;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queuedKeys = new Set<string>();
  const keptUntilAnswered = new Set<string>();

  for (const gap of [...(result.automationGaps || [])]) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'discard') continue;

    const step = findSkippedOracleStep(result, gap);
    const gapStep = (step && step.kind === 'discard')
      ? step
      : { kind: 'discard', raw: String(gap.raw || '') };
    if (pendingDiscardSelectionsForSource(gameId, params.controller, sourceId, sourceName, String((gapStep as any).raw || ''))) {
      dropQueuedDiscardChoiceGaps(state, result, gapStep, ctx);
      if (!step || step.kind !== 'discard' || replaying) continue;
    }
    if (!step || step.kind !== 'discard') continue;

    const drawnRef = Number((result as { lastReferenceAmount?: number }).lastReferenceAmount);
    const stepRaw = String((step as { raw?: string }).raw || '');
    const wantsRefAmount = /drawn this way|that many|returned this way|exiled this way|discarded this way|sacrificed this way|equal to (?:its|that)/i.test(stepRaw)
      || params.irCtx?.referenceAmount === undefined;
    const discardCtx = wantsRefAmount && Number.isFinite(drawnRef) && drawnRef > 0
      ? { ...params.irCtx, referenceAmount: drawnRef }
      : params.irCtx;
    const builtPrompts = collectDiscardSelectionOptionsForStep(state, step, discardCtx);
    const queueablePrompts = builtPrompts.filter((built) => {
      if (!built || built.options.length === 0) return false;
      return built.anyNumberDiscard === true || built.discardCount > 0;
    });
    for (let promptIndex = 0; promptIndex < queueablePrompts.length; promptIndex += 1) {
      const built = queueablePrompts[promptIndex];

      const queueKey = `discard:${String((step as any).raw || '')}:${built.playerId}`;
      if (queuedKeys.has(queueKey)) continue;
      queuedKeys.add(queueKey);

      try {
        const existing = ResolutionQueueManager
          .getStepsForPlayer(gameId, built.playerId)
          .find(
            (candidate) =>
              candidate.type === ResolutionStepType.DISCARD_SELECTION &&
              sourceId &&
              String((candidate as any)?.sourceId || '') === sourceId &&
              String((candidate as any)?.description || '').includes(String((step as any).raw || ''))
          );
        if (existing || replaying) {
          dropQueuedDiscardChoiceGaps(state, result, step, ctx);
          continue;
        }
      } catch {
        // ignore
      }

      const discardWho = String((step as { who?: { kind?: string } }).who?.kind || '');
      const thatPlayerId = String(built.handOwnerPlayerId || built.playerId || '').trim();
      const resumeResult = promptIndex === queueablePrompts.length - 1
        ? result
        : { ...result, pendingContinuationSteps: undefined };
      const queuedStep = ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
        type: ResolutionStepType.DISCARD_SELECTION,
        playerId: built.playerId,
        description: `${sourceName}: ${String((step as any).raw || 'Discard')}`,
        mandatory: (step as any).optional !== true,
        sourceId,
        sourceName,
        hand: built.options,
        discardCount: built.discardCount,
        minDiscardCount: built.minDiscardCount,
        maxDiscardCount: built.maxDiscardCount,
        anyNumberDiscard: built.anyNumberDiscard === true,
        currentHandSize: built.currentHandSize,
        maxHandSize: built.maxHandSize,
        ...(built.handOwnerPlayerId ? { handOwnerPlayerId: built.handOwnerPlayerId } : {}),
        ...((discardWho === 'target_player' || discardWho === 'target_opponent') && thatPlayerId
          ? { oracleIrTargetPlayerId: thatPlayerId }
          : {}),
        reason: 'effect',
        ...((step as any).destination === 'exile' ? { destination: 'exile' } : {}),
      } as any, resumeResult, params) as any);
      appendQueuedResolutionPromptEvent(ctx, {
        playerId: built.playerId,
        sourceId,
        queuedResolutionStep: queuedStep,
      });
      const raw = String((step as any).raw || '').trim();
      if (discardGapStaysUntilAnswered(step as any)) keptUntilAnswered.add(raw);
      else dropQueuedDiscardChoiceGaps(state, result, step, ctx);
    }
  }
  dropDiscardChoiceGapsMatchingPendingPrompts(ctx, state, result, {
    controller: params.controller,
    sourceId,
    sourceName,
  }, keptUntilAnswered);
  queueRevealAnyNumberFromHandPrompts(ctx, state, result, params);
}

function queueRevealAnyNumberFromHandPrompts(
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

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap) || String(gap.stepKind || '') !== 'reveal_hand') continue;
    const step = findSkippedOracleStep(result, gap);
    const raw = String((step as any)?.raw || gap.raw || '').trim();
    const filterMatch = raw.match(/^reveal\s+any\s+number\s+of\s+(.+?)\s+cards\s+in\s+your\s+hand\.?$/i);
    if (!step || step.kind !== 'reveal_hand' || !filterMatch) continue;

    const players = resolvePlayers(state, (step as any).who, params.irCtx);
    const playerId = (players[0] || params.controller) as PlayerID;
    const player = (state.players || []).find((entry: any) => String(entry?.id || '') === String(playerId));
    const hand = readPlayerZoneCards(state, playerId, player, 'hand');
    const filterText = String(filterMatch[1] || '').trim();
    const options = hand
      .filter((card: any) => cardMatchesLookChooseSelector(card, filterText))
      .map((card: any) => {
        const id = String(card?.id || card?.card?.id || '').trim();
        const label = String(card?.name || card?.card?.name || 'Unknown').trim() || 'Unknown';
        return id ? { id, label, description: label } : null;
      })
      .filter(Boolean);
    if (options.length === 0) continue;

    const queuedStep = ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.DISCARD_SELECTION,
      playerId,
      description: `${sourceName}: ${raw}`,
      mandatory: true,
      sourceId,
      sourceName,
      hand: options,
      discardCount: 0,
      minDiscardCount: 0,
      maxDiscardCount: options.length,
      anyNumberDiscard: true,
      currentHandSize: options.length,
      maxHandSize: 0,
      reason: 'effect',
      revealFromHand: true,
      ...(params.irCtx?.targetSpellId ? { oracleIrTargetSpellId: params.irCtx.targetSpellId } : {}),
    } as any, result, params) as any);
    appendQueuedResolutionPromptEvent(ctx, {
      playerId,
      sourceId,
      queuedResolutionStep: queuedStep,
    });
    const kept = (result.automationGaps || []).filter((gap) => !(
      gap.classification === 'player_choice'
      && String(gap.stepKind || '') === 'reveal_hand'
      && String(gap.raw || '').trim() === raw
    ));
    if (kept.length !== (result.automationGaps || []).length) {
      (result as unknown as { automationGaps: typeof kept }).automationGaps = kept;
      if (Array.isArray(state?.oracleAutomationGaps)) {
        state.oracleAutomationGaps = state.oracleAutomationGaps.filter((gap: any) => !(
          gap?.classification === 'player_choice'
          && String(gap?.stepKind || '') === 'reveal_hand'
          && String(gap?.raw || '').trim() === raw
        ));
      }
    }
  }
}

export function queueProliferateChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
  }
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queuedKeys = new Set<string>();

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'proliferate') continue;

    const step = findSkippedOracleStep(result, gap);
    if (!step || step.kind !== 'proliferate') continue;

    const availableTargets = getProliferateChoiceTargets(state);
    if (availableTargets.length <= 1) continue;

    // Plain "Proliferate." has no `who` selector; resolvePlayers needs one (it reads selector.kind).
    const proliferateWho = (step as any).who;
    const choosingPlayerId =
      (proliferateWho ? resolvePlayers(state, proliferateWho, params.irCtx)[0] : undefined) || params.controller;

    const skipReplacement = (step as any).skipProliferateReplacement === true
      || (gap.metadata as any)?.skipProliferateReplacement === true;
    const actionCount = getProliferateActionCount(state?.battlefield, choosingPlayerId, { skipReplacement });

    for (let actionIndex = 0; actionIndex < actionCount; actionIndex += 1) {
      const queueKey = `proliferate:${String((step as any).raw || '')}:${choosingPlayerId}:${actionIndex}`;
      if (queuedKeys.has(queueKey)) continue;
      queuedKeys.add(queueKey);

      try {
        const proliferateId = `${sourceId || sourceName}:${String((step as any).raw || 'proliferate')}:${actionIndex}`;
        const existing = ResolutionQueueManager
          .getStepsForPlayer(gameId, choosingPlayerId)
          .find(
            (candidate) =>
              candidate.type === ResolutionStepType.PROLIFERATE &&
              sourceId &&
              String((candidate as any)?.sourceId || '') === sourceId &&
              String((candidate as any)?.proliferateId || '') === proliferateId
          );
        if (existing) continue;

        ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
          type: ResolutionStepType.PROLIFERATE,
          playerId: choosingPlayerId,
          description: actionCount > 1
            ? `${sourceName}: ${String((step as any).raw || 'Proliferate')} (${actionIndex + 1}/${actionCount})`
            : `${sourceName}: ${String((step as any).raw || 'Proliferate')}`,
          mandatory: (step as any).optional !== true,
          sourceId,
          sourceName,
          proliferateId,
          // Replacement-created actions do not re-apply Tekuthal (CR 614.5).
          skipProliferateReplacement: true,
          availableTargets: availableTargets.map((target) => ({
            id: target.id,
            name: target.name,
            counters: { ...target.counters },
            isPlayer: target.isPlayer,
            type: target.type,
            ...(target.controller ? { controller: target.controller } : {}),
          })),
        } as any, result, params) as any);
      } catch (err) {
        reportHookFailure('oracle-ir.proliferate-prompt', err, { source: 'oracleIrServerDiscardProliferatePrompts', cardName: sourceName });
      }
    }
  }
}

