// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerResumeAndChoiceApply.ts
// Origin parent: server/src/state/modules/oracleIrServerZoneSync.ts
// Cluster moved: sacrifice choice prompts, unless-discard/unless-pay resume,
//   resumeOracleIRRemainingStepsFromResolution,
//   resumeOracleIRStepWithChoiceFromResolution, plus selection-id helpers
//   and mergeOracleIrContinuationResult.
// Public entry symbols: queueSacrificeChoicePromptsFromOracleIRResult,
//   resumeOracleIRUnlessDiscardsFromResolution,
//   resumeOracleIRUnlessPayFromResolution,
//   resumeOracleIRRemainingStepsFromResolution,
//   resumeOracleIRStepWithChoiceFromResolution.
// Binds sacrifice into oracleIrServerApplyDeps at module load.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import {
  buildOracleIRExecutionContext,
  type OracleIRExecutionContext,
  type OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolveBoundSelfOrSourceCreatureTargetId } from '../../../../../rules-engine/src/oracleIRExecutorBoundSelfCreatureTarget.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerUtils.js';
import { buildSacrificeTargetSelectionOptions } from '../../../../../rules-engine/src/oracleIRExecutorBattlefieldStepHandlers.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  isOracleIrPlayerChoiceGap,
  scrySurveilResumeSelection,
} from '../oracleIrServerPromptResumeUtils.js';
import {
  persistOracleIrCompoundDrawAfterResolution,
  readAppliedStepKindsFromState,
  readStepLedgerFromState,
  resolveOracleIrChoiceStepIndex,
  resolveOracleIrContinuationStepIndex,
} from '../oracleIrTransitionPipeline.js';
import { applyOracleIRStepsOnServer } from './oracleIrServerApplyOnServer.js';
import { applyDieRollAgainChoiceFromResolution } from './oracleIrServerDieRollAgainPrompts.js';
import { applyChooseDieResultChoiceFromResolution } from './oracleIrServerChooseDieResultPrompts.js';
import {
  poolKeyToManaSymbol,
  buildChosenManaFromDistribution,
} from './oracleIrServerManaCounterChoicePrompts.js';
import { bindQueueSacrificeChoicePromptsFromOracleIRResult } from './oracleIrServerApplyDeps.js';
import { clearResumedPlayerChoiceGaps } from './oracleIrAnsweredChoiceGaps.js';
import {
  extractBottomOrderIds,
  extractWarpWorldChoiceId,
} from './oracleIrServerWarpWorldChoicePrompts.js';
import {
  parseJsonArrayRecord,
  parseJsonRecord,
  WARP_WORLD_CHOICE_AURA,
  WARP_WORLD_CHOICE_COMMANDER,
  WARP_WORLD_CHOICE_REMAINDER,
} from '../../../../../rules-engine/src/oracleIRExecutorWarpWorldInteractive.js';

type MutableOracleIRExecutionResult = {
  -readonly [K in keyof OracleIRExecutionResult]: OracleIRExecutionResult[K];
};

function mergeOracleIrContinuationResult(
  target: OracleIRExecutionResult,
  continuation: OracleIRExecutionResult,
): void {
  const mutable = target as MutableOracleIRExecutionResult;
  mutable.appliedSteps = [...mutable.appliedSteps, ...continuation.appliedSteps];
  mutable.skippedSteps = continuation.skippedSteps;
  mutable.pendingOptionalSteps = continuation.pendingOptionalSteps;
  mutable.pendingContinuationSteps = continuation.pendingContinuationSteps;
  mutable.automationGaps = continuation.automationGaps;
}

function queueSacrificeChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
    irCtx: OracleIRExecutionContext;
    targetPlayerId?: PlayerID;
    triggerItem?: any;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const queuedKeys = new Set<string>();
  const boundTargetPlayerId = String(
    params.targetPlayerId || (params.irCtx as any)?.selectorContext?.targetPlayerId || '',
  ).trim() || undefined;
  let hadUnqueueableSacrificeGap = false;
  const fizzledSacrificeSteps: OracleEffectStep[] = [];

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'sacrifice') continue;

    const step = (result.skippedSteps || []).find(
      (candidate) =>
        candidate.kind === 'sacrifice' &&
        String((candidate as any).raw || '') === String(gap.raw || '')
    ) as OracleEffectStep | undefined;
    if (!step || step.kind !== 'sacrifice') continue;
    if (
      String((step as any).who?.kind || '') === 'each_opponent'
      && (
        (step as any).optional === true
        || /\bof their choice\b/i.test(String((step as any).raw || ''))
        || /\bchooses?\b/i.test(String((step as any).raw || ''))
      )
    ) continue;

    const built = buildSacrificeTargetSelectionOptions(state, step, params.irCtx);
    if (!built || built.options.length === 0) {
      hadUnqueueableSacrificeGap = true;
      fizzledSacrificeSteps.push(step);
      continue;
    }

    const queueKey = `sacrifice:${String((step as any).raw || '')}`;
    if (queuedKeys.has(queueKey)) continue;
    queuedKeys.add(queueKey);

    const resolvedPlayers = resolvePlayers(state, (step as any).who, params.irCtx);
    const rawPriorChosen = [
      ...(Array.isArray(params.irCtx?.chosenObjectIds) ? params.irCtx.chosenObjectIds : []),
      ...(Array.isArray((params.irCtx as any)?.selectorContext?.chosenObjectIds)
        ? (params.irCtx as any).selectorContext.chosenObjectIds
        : []),
    ];
    const priorChosenIds = Array.from(
      new Set(rawPriorChosen.map((id) => String(id || '').trim()).filter(Boolean)),
    );
    const priorChosenSet = new Set(priorChosenIds);
    let choosingPlayerId: PlayerID = (resolvedPlayers[0] || params.controller) as PlayerID;
    let playerValidTargets = built.options;
    if (resolvedPlayers.length > 1) {
      const bfControllerById = new Map<string, string>();
      for (const perm of Array.isArray(state?.battlefield) ? state.battlefield : []) {
        const pid = String(perm?.id || '').trim();
        if (pid) bfControllerById.set(pid, String(perm?.controller || '').trim());
      }
      const optionsByPlayer = new Map<string, typeof built.options>();
      for (const pid of resolvedPlayers) {
        optionsByPlayer.set(
          String(pid),
          built.options.filter((opt) => bfControllerById.get(String(opt?.id || '').trim()) === String(pid)),
        );
      }
      const nextNeedingChoice = resolvedPlayers.find((pid) => {
        const opts = optionsByPlayer.get(String(pid)) || [];
        const pickedCount = opts.filter((opt) => priorChosenSet.has(String(opt?.id || '').trim())).length;
        return opts.length > built.minTargets && pickedCount < built.minTargets;
      }) || resolvedPlayers.find((pid) => {
        const opts = optionsByPlayer.get(String(pid)) || [];
        const pickedCount = opts.filter((opt) => priorChosenSet.has(String(opt?.id || '').trim())).length;
        return opts.length > 0 && pickedCount < built.minTargets;
      });
      if (nextNeedingChoice) {
        choosingPlayerId = nextNeedingChoice as PlayerID;
        const scoped = optionsByPlayer.get(String(nextNeedingChoice)) || [];
        if (scoped.length > 0) playerValidTargets = scoped;
      }
    }

    const stepRaw = String((step as any).raw || '');
    const sacrificeWhatText = String((step as any)?.what?.text || (step as any)?.what?.raw || '').trim();
    const isAnnihilatorStyleSacrifice =
      /\bdefending player sacrifices\b/i.test(stepRaw)
      || (/\bannihilator\b/i.test(params.sourceName || '') && /\bpermanents?\b/i.test(sacrificeWhatText));
    const annihilatorCountMatch = sacrificeWhatText.match(/^(\d+)\s+permanents?$/i);
    const annihilatorRequiredCount = annihilatorCountMatch
      ? Math.max(1, Number.parseInt(String(annihilatorCountMatch[1] || '1'), 10))
      : built.minTargets;

    ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.TARGET_SELECTION,
      playerId: choosingPlayerId,
      description: `${sourceName}: ${String((step as any).raw || 'Sacrifice')}`,
      mandatory: true,
      sourceId,
      sourceName,
      validTargets: playerValidTargets,
      ...(resolvedPlayers.length > 1 ? { oracleIrAccumulatedChoiceIds: priorChosenIds } : {}),
      targetTypes: ['permanent'],
      minTargets: built.minTargets,
      maxTargets: built.maxTargets,
      targetDescription: String((step as any).raw || 'Choose permanents to sacrifice'),
      ...(isAnnihilatorStyleSacrifice
        ? {
          annihilatorChoice: true,
          sacrificeSelection: true,
          sacrificePermanentType: 'permanent',
          sacrificeCount: built.minTargets,
          sacrificeReason: `${sourceName}'s Annihilator ${annihilatorRequiredCount} triggered`,
          sacrificeSourceName: sourceName,
        }
        : {}),
      oracleIrChoiceStepJson: JSON.stringify([step]),
      oracleIrControllerId: params.controller,
      oracleIrSourceId: sourceId,
      oracleIrSourceName: sourceName,
      ...(boundTargetPlayerId ? { oracleIrTargetPlayerId: boundTargetPlayerId } : {}),
    } as any, result, params) as any);
  }

  if (!hadUnqueueableSacrificeGap) return;

  const pending = result.pendingContinuationSteps;
  if (!Array.isArray(pending) || pending.length === 0) return;

  const continuationResult = resumeOracleIRRemainingStepsFromResolution(ctx, {
    controller: params.controller,
    sourceId,
    sourceName,
    steps: pending,
    targetPlayerId: params.targetPlayerId,
    triggerItem: params.triggerItem,
  });
  if (!continuationResult) return;

  mergeOracleIrContinuationResult(result, continuationResult);
  if (fizzledSacrificeSteps.length > 0) {
    const mutable = result as MutableOracleIRExecutionResult;
    mutable.appliedSteps = [...mutable.appliedSteps, ...fizzledSacrificeSteps];
  }
}

bindQueueSacrificeChoicePromptsFromOracleIRResult(queueSacrificeChoicePromptsFromOracleIRResult);

export function extractOracleIrSelectionIds(selections: unknown): string[] {
  if (typeof selections === 'string') {
    const id = selections.trim();
    return id ? [id] : [];
  }
  if (Array.isArray(selections)) {
    return selections
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry === 'object') {
          return String((entry as any).id || (entry as any).optionId || (entry as any).value || '').trim();
        }
        return '';
      })
      .filter(Boolean);
  }
  if (selections && typeof selections === 'object') {
    const record = selections as Record<string, unknown>;
    for (const key of ['selectedIds', 'selectedCardIds', 'selectedTargetIds', 'targets', 'selections']) {
      if (Array.isArray(record[key])) {
        return extractOracleIrSelectionIds(record[key]);
      }
    }
  }
  return [];
}

export function resumeOracleIRUnlessDiscardsFromResolution(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourceId?: string;
    sourceName?: string;
    steps: readonly OracleEffectStep[];
    choice: 'discard' | 'decline';
    targetPlayerId?: PlayerID;
  },
): OracleIRExecutionResult {
  const choiceBinding = { unlessDiscardsChoice: params.choice };

  const irCtx = buildOracleIRExecutionContext(
    {
      controllerId: params.controller,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      selectorContext: choiceBinding,
      ...choiceBinding,
    },
    {
      targetPlayerId: params.targetPlayerId,
    },
  );

  return applyOracleIRStepsOnServer(
    ctx,
    (ctx as any).state,
    params.steps,
    irCtx,
    { allowOptional: false },
    {
      controller: params.controller,
      targetPlayerId: params.targetPlayerId,
    },
  );
}

export function resumeOracleIRUnlessPayFromResolution(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourceId?: string;
    sourceName?: string;
    steps: readonly OracleEffectStep[];
    unlessPayKind: 'mana' | 'life';
    choice: 'pay' | 'decline';
    targetPlayerId?: PlayerID;
    targetSpellId?: string;
    targetPermanentId?: string;
    unlessPaysManaAmount?: string;
  },
): OracleIRExecutionResult {
  const choiceBinding =
    params.unlessPayKind === 'mana'
      ? { unlessPaysManaChoice: params.choice as 'pay' | 'decline' }
      : { unlessPaysLifeChoice: params.choice as 'pay' | 'decline' };
  const amountBinding = params.unlessPaysManaAmount
    ? { unlessPaysManaAmount: params.unlessPaysManaAmount }
    : {};

  const irCtx = buildOracleIRExecutionContext(
    {
      controllerId: params.controller,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      targetSpellId: params.targetSpellId,
      targetPermanentId: params.targetPermanentId,
      selectorContext: {
        ...choiceBinding,
        ...amountBinding,
        ...(params.targetPermanentId ? { targetPermanentId: params.targetPermanentId } : {}),
      },
      ...choiceBinding,
      ...amountBinding,
    },
    {
      targetPlayerId: params.targetPlayerId,
      targetSpellId: params.targetSpellId,
    },
  );

  return applyOracleIRStepsOnServer(
    ctx,
    (ctx as any).state,
    params.steps,
    irCtx,
    { allowOptional: false },
    {
      controller: params.controller,
      targetPlayerId: params.targetPlayerId,
    },
  );
}

function bindChosenIdsToBattlefieldPermanentIds(state: any, chosenIds: readonly string[]): string[] {
  const wanted = new Set(chosenIds.map((id) => String(id || '').trim()).filter(Boolean));
  if (wanted.size === 0) return [];
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const perm of (state?.battlefield || []) as any[]) {
    const permanentId = String(perm?.id || '').trim();
    const cardId = String(perm?.card?.id || '').trim();
    if (!permanentId || seen.has(permanentId)) continue;
    if (!wanted.has(permanentId) && !wanted.has(cardId)) continue;
    seen.add(permanentId);
    resolved.push(permanentId);
  }
  return resolved;
}

export function resumeOracleIRRemainingStepsFromResolution(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    sourceId?: string;
    sourceName?: string;
    sourceObjectType?: 'spell' | 'ability';
    alternateCostPaid?: boolean;
    paidAlternateCostRaw?: string;
    steps: readonly OracleEffectStep[];
    targetPlayerId?: PlayerID;
    targetSpellId?: string;
    targetPermanentId?: string;
    triggerItem?: any;
    chosenObjectIds?: readonly string[];
    selectorContext?: Record<string, unknown>;
    xValue?: number;
    referenceAmount?: number;
    energyPaidThisWay?: number;
    voteChoiceCounts?: Readonly<Record<string, number>>;
    winningVoteChoice?: string | null;
    lastMovedCards?: readonly unknown[];
    lastSacrificedPermanents?: readonly unknown[];
  },
): OracleIRExecutionResult | null {
  if (!Array.isArray(params.steps) || params.steps.length === 0) {
    return null;
  }

  const state = (ctx as any).state;
  const continuationStepIndex = resolveOracleIrContinuationStepIndex(state);
  const chosenObjectIds = (params.chosenObjectIds || [])
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  const boundBattlefieldIds = bindChosenIdsToBattlefieldPermanentIds(state, chosenObjectIds);
  const resumeChosenIds = boundBattlefieldIds.length > 0 ? boundBattlefieldIds : chosenObjectIds;
  const selectorContext = params.selectorContext
    ? {
        ...params.selectorContext,
        ...(resumeChosenIds.length > 0 ? { chosenObjectIds: resumeChosenIds } : {}),
      }
    : (resumeChosenIds.length > 0 ? { chosenObjectIds: resumeChosenIds } : undefined);
  const xValue = Number(params.xValue);
  const referenceAmount = Number(params.referenceAmount);
  const chosenNumber = Number((params.selectorContext as { chosenNumber?: number } | undefined)?.chosenNumber);

  const irCtx = buildOracleIRExecutionContext(
    {
      controllerId: params.controller,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      ...(params.sourceObjectType ? { sourceObjectType: params.sourceObjectType } : {}),
      ...(typeof params.alternateCostPaid === 'boolean' ? { alternateCostPaid: params.alternateCostPaid } : {}),
      ...(params.paidAlternateCostRaw ? { paidAlternateCostRaw: params.paidAlternateCostRaw } : {}),
      targetSpellId: params.targetSpellId,
      ...(params.targetPermanentId ? { targetPermanentId: params.targetPermanentId } : {}),
      currentStepIndex: continuationStepIndex,
      stepLedger: readStepLedgerFromState(state),
      appliedStepKinds: readAppliedStepKindsFromState(state),
      ...(Number.isFinite(xValue) ? { xValue } : {}),
      ...(Number.isFinite(referenceAmount)
        ? { referenceAmount: Math.max(0, Math.floor(referenceAmount)) }
        : {}),
      ...(Number.isFinite(chosenNumber) ? { chosenNumber: Math.floor(chosenNumber) } : {}),
      ...(Number.isFinite(Number(params.energyPaidThisWay))
        ? { energyPaidThisWay: Math.max(0, Math.floor(Number(params.energyPaidThisWay))) }
        : {}),
      ...(selectorContext ? { selectorContext } : {}),
      ...(boundBattlefieldIds.length > 0 ? { lastMovedBattlefieldPermanentIds: boundBattlefieldIds } : {}),
      ...(Array.isArray(params.lastMovedCards) && params.lastMovedCards.length > 0
        ? { lastMovedCards: params.lastMovedCards }
        : {}),
      ...(Array.isArray(params.lastSacrificedPermanents) && params.lastSacrificedPermanents.length > 0
        ? { lastSacrificedPermanents: params.lastSacrificedPermanents }
        : {}),
      ...(params.voteChoiceCounts ? { voteChoiceCounts: params.voteChoiceCounts } : {}),
      ...(typeof params.winningVoteChoice !== 'undefined'
        ? { winningVoteChoice: params.winningVoteChoice }
        : {}),
    },
    {
      targetPlayerId: params.targetPlayerId,
      targetSpellId: params.targetSpellId,
      ...(params.targetPermanentId ? { targetPermanentId: params.targetPermanentId } : {}),
      ...(resumeChosenIds.length > 0 ? { chosenObjectIds: resumeChosenIds } : {}),
      ...(Number.isFinite(referenceAmount)
        ? { referenceAmount: Math.max(0, Math.floor(referenceAmount)) }
        : {}),
      ...(params.voteChoiceCounts ? { voteChoiceCounts: params.voteChoiceCounts } : {}),
      ...(typeof params.winningVoteChoice !== 'undefined'
        ? { winningVoteChoice: params.winningVoteChoice }
        : {}),
    },
  );

  const controller = String(params.controller || '').trim() as PlayerID;
  if (!controller) {
    return null;
  }

  const handIdsBefore = new Set<string>(
    ((ctx as any).state?.zones?.[controller]?.hand || [])
      .map((card: any) => String(card?.id || '').trim())
      .filter(Boolean),
  );

  const optionalTriggerAccepted = params.triggerItem?.optionalTriggeredAbilityDecisionApplied === true;
  const result = applyOracleIRStepsOnServer(
    ctx,
    state,
    params.steps,
    irCtx,
    { allowOptional: optionalTriggerAccepted },
    {
      controller,
      targetPlayerId: params.targetPlayerId,
      triggerItem: params.triggerItem,
      compoundResume: true,
    },
  );

  if (result && !(ctx as any).isReplaying) {
    persistOracleIrCompoundDrawAfterResolution(ctx, {
      controller,
      result,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      handIdsBefore,
    });
  }

  return result;
}

export function resumeOracleIRStepWithChoiceFromResolution(
  ctx: GameContext,
  params: {
    controller: PlayerID;
    answeringPlayerId?: string;
    sourceId?: string;
    sourceName?: string;
    steps: readonly OracleEffectStep[];
    chosenObjectIds?: readonly string[];
    selectorContext?: Record<string, unknown>;
    targetPlayerId?: PlayerID;
    targetSpellId?: string;
    allowOptional?: boolean;
    xValue?: number;
    referenceAmount?: number;
    lastMovedCards?: readonly unknown[];
    lastSacrificedPermanents?: readonly unknown[];
    lastMovedCountByPlayer?: Readonly<Record<string, number>>;
  },
): OracleIRExecutionResult | null {
  if (!Array.isArray(params.steps) || params.steps.length === 0) {
    return null;
  }

  const explicitObjectChoice = Array.isArray(params.chosenObjectIds)
    || Array.isArray(params.selectorContext?.chosenObjectIds);
  const chosenObjectIds = (
    params.chosenObjectIds
    ?? (Array.isArray(params.selectorContext?.chosenObjectIds)
      ? (params.selectorContext!.chosenObjectIds as readonly string[])
      : [])
  )
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  const selectorContext: Record<string, unknown> = {
    ...(params.selectorContext || {}),
    ...(explicitObjectChoice ? { chosenObjectIds } : {}),
  };

  const state = (ctx as any).state;
  if (!String(selectorContext.chosenCreatureType || '').trim()) {
    const sourceId = String(params.sourceId || '').trim();
    const sourcePermanent = (Array.isArray(state?.battlefield) ? state.battlefield : []).find((permanent: any) => {
      const permanentId = String(permanent?.id || '').trim();
      return Boolean(sourceId) && (permanentId === sourceId || String(permanent?.card?.id || '').trim() === sourceId);
    });
    const chosenCreatureType = String(
      sourcePermanent?.chosenCreatureType
      || sourcePermanent?.card?.chosenCreatureType
      || '',
    ).trim();
    if (chosenCreatureType) selectorContext.chosenCreatureType = chosenCreatureType;
  }
  clearResumedPlayerChoiceGaps(state, params.steps, { sourceId: params.sourceId, sourceName: params.sourceName });
  const choiceStepIndex = resolveOracleIrChoiceStepIndex(state);
  const xValue = Number(params.xValue);
  const referenceAmount = Number(params.referenceAmount);

  const irCtx = buildOracleIRExecutionContext(
    {
      controllerId: params.controller,
      sourceId: params.sourceId,
      sourceName: params.sourceName,
      targetSpellId: params.targetSpellId,
      currentStepIndex: choiceStepIndex,
      stepLedger: readStepLedgerFromState(state),
      appliedStepKinds: readAppliedStepKindsFromState(state),
      ...(Number.isFinite(xValue) ? { xValue } : {}),
      ...(Number.isFinite(referenceAmount)
        ? { referenceAmount: Math.max(0, Math.floor(referenceAmount)) }
        : {}),
      ...(typeof params.selectorContext?.targetPermanentId === 'string'
        ? { targetPermanentId: String(params.selectorContext.targetPermanentId) }
        : {}),
      ...(Array.isArray(params.lastMovedCards) && params.lastMovedCards.length > 0
        ? { lastMovedCards: params.lastMovedCards }
        : {}),
      ...(Array.isArray(params.lastSacrificedPermanents) && params.lastSacrificedPermanents.length > 0
        ? { lastSacrificedPermanents: params.lastSacrificedPermanents }
        : {}),
      ...(params.lastMovedCountByPlayer && Object.keys(params.lastMovedCountByPlayer).length > 0
        ? { lastMovedCountByPlayer: params.lastMovedCountByPlayer }
        : {}),
      selectorContext,
    },
    {
      targetPlayerId: params.targetPlayerId,
      targetSpellId: params.targetSpellId,
      targetPermanentId: typeof params.selectorContext?.targetPermanentId === 'string'
        ? String(params.selectorContext.targetPermanentId)
        : undefined,
      chosenObjectIds: explicitObjectChoice ? chosenObjectIds : (chosenObjectIds.length > 0 ? chosenObjectIds : undefined),
      ...(params.selectorContext || {}),
    },
  );

  let finalIrCtx = irCtx;
  if (
    explicitObjectChoice
    && chosenObjectIds.length === 0
    && params.steps.length === 1
    && (params.steps[0]?.kind === 'look_choose_from_top' || params.steps[0]?.kind === 'look_select_top')
  ) {
    const lookStep = params.steps[0] as any;
    const lookPlayers = resolvePlayers(state, lookStep.who || { kind: 'you' }, irCtx);
    let forceNonInteractiveLookResume = lookPlayers.length <= 1;
    if (lookPlayers.length > 1 && params.answeringPlayerId) {
      const answerKey = `${String(params.sourceId || params.sourceName || '').trim()}:${String(lookStep.raw || '').trim()}`;
      const bag = ((state as any).oracleIrLookChooseAnsweredPlayers ||= {});
      const listed = new Set(
        (Array.isArray(bag[answerKey]) ? bag[answerKey] : [])
          .map((id: unknown) => String(id || '').trim())
          .filter(Boolean),
      );
      listed.add(String(params.answeringPlayerId).trim());
      bag[answerKey] = [...listed];
      forceNonInteractiveLookResume = lookPlayers.every((pid) => listed.has(String(pid)));
    }
    if (forceNonInteractiveLookResume) {
      finalIrCtx = {
        ...irCtx,
        interactivePlayerChoices: false,
        deferOptionalLookChoices: true,
      };
    }
  }

  return applyOracleIRStepsOnServer(
    ctx,
    state,
    params.steps,
    finalIrCtx,
    { allowOptional: params.allowOptional === true },
    {
      controller: params.controller,
      targetPlayerId: params.targetPlayerId,
    },
  );
}

