import type { PlayerID } from '../../../../shared/src/index.js';
import type { OracleEffectStep, OracleQuantity } from '../../../../rules-engine/src/oracleIR.js';
import {
  applyOracleIRStepsToGameState,
  buildOracleIRExecutionContext,
  type OracleIRExecutionContext,
  type OracleIRExecutionOptions,
  type OracleIRExecutionResult,
} from '../../../../rules-engine/src/oracleIRExecutor.js';
import { resolveSingleCreatureTargetId } from '../../../../rules-engine/src/oracleIRExecutorCreatureStepUtils.js';
import { resolveBoundSelfOrSourceCreatureTargetId } from '../../../../rules-engine/src/oracleIRExecutorBoundSelfCreatureTarget.js';
import { resolveOracleQuantity, resolveOracleQuantityForPlayer } from '../../../../rules-engine/src/oracleIRExecutorResolveQuantity.js';
import { tryEvaluateCombatDamageReferenceCount } from '../../../../rules-engine/src/oracleIRExecutorCombatDamageCounts.js';
import { normalizeOracleManaCostString } from '../../../../rules-engine/src/oracleIRExecutorManaUtils.js';
import {
  getPlayableUntilTurnForImpulseDuration,
  impulseExileTopIsDiscoverCastOrHand,
  impulseExileTopRequiresChooseOne,
  resolvePlayers,
} from '../../../../rules-engine/src/oracleIRExecutorPlayerUtils.js';
import { buildSacrificeTargetSelectionOptions } from '../../../../rules-engine/src/oracleIRExecutorBattlefieldStepHandlers.js';
import {
  collectDiscardSelectionOptionsForStep,
  buildExploreDecisionFromStep,
  buildMoveZoneSelectionOptions,
  buildPlayerChoiceAmongThemSelectionOptions,
} from '../../../../rules-engine/src/oracleIRExecutorPlayerStepHandlers.js';
import { getProliferateChoiceTargets, buildPopulateTargetSelectionOptions } from '../../../../rules-engine/src/oracleIRExecutorKeywordStepHandlers.js';
import { getExploreActionCount, getProliferateActionCount } from './keywordActionRepetition.js';
import { queueFlipCoinLifeStakesLoop } from './flipCoinLifeStakes.js';
import { ResolutionQueueManager, ResolutionStepStatus, ResolutionStepType } from '../resolution/index.js';
import { appendQueuedResolutionPromptEvent } from './resolutionPromptEvents.js';
import {
  attachOracleIrResumeMetadata,
  resumeCounterTargetSpellId,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
  normalizeTopLibraryPromptCard,
  unwrapYouDoResumeSteps,
} from './oracleIrServerPromptResumeUtils.js';
import { queueTopLibraryChoicePromptsFromOracleIRResult } from './oracleIrServerScrySurveilPromptUtils.js';
import { clearAnsweredPlayerChoiceGaps } from './oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.js';
import { queueBlightChoicePromptsFromOracleIRResult } from './oracleIrServerBlightPromptUtils.js';
import { isOracleIrTriggerPrimaryEnabled } from './oracleIrTriggerExecution.js';
import { processSpellCounteredTriggers } from './spellCounteredTriggerUtils.js';
import {
  emitTriggersAfterOracleIRApply,
  snapshotBattlefieldForTriggerEmission,
} from './oracleIrPostApplyTriggerEmission.js';
import { queuePayLifeTriggers } from './triggers/pay-life.js';
import { evaluateCounterPlacementReplacementEvent, evaluateMillReplacementEvent } from './replacement-effects.js';
import { processDrawTriggers, processMillTriggers } from './zones.js';
import { recordCardPutIntoGraveyardThisTurn } from './turn-tracking.js';
import {
  applyCopyPermanentTriggerStep,
  copyPermanentTriggerStepNeedsTargetSelectionQueue,
} from './trigger-copy-permanent.js';
import { queueCopySpellStackPushFromOracleIRResult, queueCastableCopiedSpellPromptsFromOracleIRResult } from './oracleIrServerCopySpellSync.js';
import { appendCopyTriggeredAbilityResolveEvent } from './triggerAbilityCopyUtils.js';
import { payManaCostWithAvailableSources } from '../../socket/util.js';
import {
  syncPreparedPermanentAfterControlChange,
  resyncPreparedExileCopiesWithControllers,
} from './prepared.js';
import { scheduleExiledCardReturnToBattlefield } from './executeSpellEffect.js';
import { scheduleDelayedDrawAtNextUpkeep } from './triggerDelayedEffectUtils.js';
import { parseSimplePermanentTypeFromText } from '../../../../rules-engine/src/oracleIRExecutorBattlefieldParser.js';
import { isOracleIrOptionalStepBridgedToDedicatedResolutionPrompt } from '../../../../rules-engine/src/oracleIRPerPlayerOptional.js';
import { hasExecutorClass } from '../../../../rules-engine/src/oracleIRExecutorPermanentUtils.js';
import {
  isEachPlayerMayPutLandFromHandStep,
  isControllerMayPutLandFromHandStep,
  isBothPlayersMayPutPermanentFromHandStep,
  queueEachPlayerMayPutLandOrDrawBatch,
  queueControllerLandPlayOrDrawPrompt,
  queueLandPlayFromHandPrompt,
  queueBothPlayersMayPutPermanentFromHandPrompts,
} from './triggerLandPlayPromptUtils.js';
import { queueEachPlayerCounterPlacementPromptsFromOracleIRResult } from './triggerCounterPlacementPromptUtils.js';
import { bridgeGameStateOracleEffectsAfterOracleIR } from './triggerGameStateOracleBridgeUtils.js';
import { bridgeCreatedTokenEtbTriggersAfterOracleIR } from './triggerOracleIrTokenEtbBridge.js';
import { queueOracleIrReflexiveWhenYouDoFollowups } from './triggerReflexiveWhenYouDoQueueUtils.js';
import {
  executeLibraryChaosExchange,
  permanentMatchesLibraryChaosTarget,
  queueLibraryChaosCastOffers,
  type LibraryChaosExchangeStep,
} from './oracleIrLibraryChaosExchange.js';
import {
  applyCounterModifications,
  updateCounters,
} from './counters_tokens.js';
import { syncDerivedContinuousEffects } from './staticEffectSpec.js';
import { mirrorGraveyardCastingPermissionsToDurable } from './graveyard-permissions.js';
import { syncCastingModifierGrantsFromOracleIRResult } from './casting-modifiers.js';
import { enrichTokenCardImages } from '../../services/tokens.js';
import { debugWarn } from '../../utils/debug.js';
import {
  createOracleIRServerExecutionBridge,
  queueOracleIrDeferredReplacementPrompts,
  clearOracleIrPendingCompoundResumeOnState,
  persistOracleIrCompoundDrawAfterResolution,
  readAppliedStepKindsFromState,
  readStepLedgerFromState,
  resolveOracleIrChoiceStepIndex,
  resolveOracleIrContinuationStepIndex,
} from './oracleIrTransitionPipeline.js';
import { persistOracleIrReplayMutationsFromExecution, persistCounterDiffsFromOracleIR } from '../effects/effectProgramReplayMutationPersistence.js';
import {
  persistBattlefieldPermanentPatchesFromOracleIR,
  snapshotBattlefieldPermanentReplayPatches,
} from '../effects/battlefieldPermanentReplayPersistence.js';
import { createEmptyStepLedger } from '../../../../rules-engine/src/oracleIRStepLedger.js';
import type { OracleIRTransitionHaltState } from '../../../../rules-engine/src/oracleIRExecutionTypes.js';
import { resolveOracleIrBoundTargetSpellId } from '../../../../rules-engine/src/oracleIrTargetBinding.js';
import type { GameContext } from '../context.js';
import {
  syncIrAtNextEndStepTokenSacrificeFromOracleIRResult,
  syncIrCopyTokenProvenanceFromOracleIRResult,
  syncIrGraveyardExilesToSourcePermanentExiledCards,
  syncIrImpulseExileToPendingImpulseDraws,
  syncIrLinkedExilesFromOracleIRResult,
  syncIrPowerToughnessModifiersToTemporaryPTMods,
  syncIrPreparedStateFromOracleIRResult,
  syncIrReanimationRidersFromOracleIRResult,
  syncIrTemporaryGrantEffectsToServerTemporaryAbilities,
} from './oracleIrServerZoneSync-handlers/index.js';
import {
  queueLookChooseChoicePromptsFromOracleIRResult,
  queueSearchLibraryChoicePromptsFromOracleIRResult,
  queueChoosePileChoicePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerLibrarySearchLookChoosePilePrompts.js';
import {
  queueJoinForcesPromptsFromOracleIRResult,
  queueVotePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerVoteJoinForcesPrompts.js';
import {
  queueTapMatchingPermanentsChoicePromptsFromOracleIRResult,
  queueTapOrUntapChoicePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerTapUntapChoicePrompts.js';
import {
  queueExploreChoicePromptsFromOracleIRResult,
  queuePopulateChoicePromptsFromOracleIRResult,
  queueChangeTargetChoicePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerExplorePopulateChangeTargetPrompts.js';
import {
  queueRepeatedZoneDraftChoicePromptFromOracleIRResult,
  queueSeparateIntoPilesPromptsFromOracleIRResult,
  bridgeLibraryChaosExchangeFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerZoneDraftPilesChaosPrompts.js';
import { hasPendingWarpWorldOracleIrPrompt } from './oracleIrServerZoneSync-handlers/oracleIrServerWarpWorldChoicePrompts.js';
import { maybeFlushChaosResolutionZoneTriggersIfIdle } from './oracleIrChaosResolutionTriggerHold.js';
import {
  queueCopyPermanentChoicePromptsFromOracleIRResult,
  queueMoveZoneChoicePromptsFromOracleIRResult,
  queueMoveZoneDestinationChoicePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerCopyPermanentMoveZonePrompts.js';
import {
  collectGrantGraveyardPermissionModifyMetadata,
  resolveGrantGraveyardCastChoiceCard,
  syncGraveyardCastFreeExilePermissionsFromOracleIR,
  syncImpulseExilePlayPermissionsToState,
  queueChooseOneImpulseExilePlayPromptsFromOracleIRResult,
  queueDiscoverCastOrHandPromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerImpulseDiscoverGyPermissionPrompts.js';
import {
  applyOracleIrOptionalLifePayment,
  resolveOptionalPayLifeAmount,
  queueOptionalStepChoicePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerOptionalStepChoicePrompts.js';
import {
  persistUnqueuedPendingContinuationFromOracleIRResult,
  syncNextSpellCostReductionFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerPendingContinuationAndCostReduction.js';
import { queueUnlessPayChoicePromptsFromOracleIRResult } from './oracleIrServerZoneSync-handlers/oracleIrServerUnlessPayChoicePrompts.js';
import { tryHandleUnlessSacrificeBatchChoice } from './oracleIrServerZoneSync-handlers/oracleIrServerUnlessSacrificeChoiceApply.js';
import { resumeOracleIRRepeatProcessFromResolution } from './oracleIrServerZoneSync-handlers/oracleIrServerRepeatProcessChoicePrompts.js';
import {
  poolKeyToManaSymbol,
  buildChosenManaFromDistribution,
  queueAddManaChoicePromptsFromOracleIRResult,
  queueAddCounterTargetSelectionPromptsFromOracleIRResult,
  queueCounterDistributionPromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerManaCounterChoicePrompts.js';
import {
  queueConniveChoicePromptsFromOracleIRResult,
  queuePlayerChoicePromptsFromOracleIRResult,
  syncIrPendingDiscardFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerConnivePlayerChoicePrompts.js';
import {
  queueControllerMayPutLandFromHandPromptsFromOracleIRResult,
  queueEachPlayerMayPutLandFromHandPromptsFromOracleIRResult,
  queueBothPlayersMayPutPermanentFromHandPromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerLandFromHandPrompts.js';
import {
  queueDiscardChoicePromptsFromOracleIRResult,
  queueProliferateChoicePromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerDiscardProliferatePrompts.js';
import {
  queueRedistributeLifeTotalsPromptsFromOracleIRResult,
  queueFlipCoinLifeStakesPromptsFromOracleIRResult,
} from './oracleIrServerZoneSync-handlers/oracleIrServerLifeFlipCoinPrompts.js';
import {
  enrichBattlefieldTokenImages,
  buildShadowProbeContext,
  hydrateOracleIRPlayerZonesFromContext,
  snapshotGraveyardCardIds,
  snapshotExileCardIds,
  bridgeScheduleDelayedDrawAtNextUpkeepFromOracleIRResult,
  bridgeScheduleDelayedFlickerReturnsFromOracleIRResult,
  syncOracleIRPlayerZonesToContext,
  syncAllOracleIRPlayerZonesAfterResolution,
} from './oracleIrServerZoneSync-handlers/oracleIrServerZoneHydrateDelayedBridges.js';
import {
  snapshotBattlefieldControllers,
  snapshotBattlefieldCounters,
  syncCounterReplacementEffectsAfterOracleIR,
  syncPreparedCopiesAfterBattlefieldControllerChanges,
  syncPreparedCopiesFromControlChangeEffects,
  applyMillReplacementEffectsToSteps,
} from './oracleIrServerZoneSync-handlers/oracleIrServerMillCounterPreparedSync.js';
import { applyOracleIRStepsOnServer } from './oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.js';
import { bindQueueSacrificeChoicePromptsFromOracleIRResult } from './oracleIrServerZoneSync-handlers/oracleIrServerApplyDeps.js';
import {
  extractOracleIrSelectionIds,
  resumeOracleIRRemainingStepsFromResolution,
  resumeOracleIRStepWithChoiceFromResolution,
  resumeOracleIRUnlessDiscardsFromResolution,
  resumeOracleIRUnlessPayFromResolution,
} from './oracleIrServerZoneSync-handlers/oracleIrServerResumeAndChoiceApply.js';
import { maybeApplyOracleIrChoiceStepFromResolution } from './oracleIrServerZoneSync-handlers/oracleIrServerMaybeApplyChoiceStep.js';
import {
  parseAnyPlayerMayPaymentJson,
  resumeAnyPlayerMayAfterChoice,
  maybeQueueAnyPlayerMayPaymentSelection,
  resolveOracleIrAnyPlayerMayPaymentSelectionFromResolution,
} from './oracleIrServerZoneSync-handlers/oracleIrServerAnyPlayerMayPrompts.js';
import { queueCastFromExileResolutionPrompt } from './triggerCastFromExileUtils.js';
import { grantNextSpellCostReduction } from './nextSpellCostReduction.js';
import { describeAnyPlayerMayPayment, type AnyPlayerMayPayment } from '../../../../rules-engine/src/oracleIRAnyPlayerMay.js';
import {
  maybeResumeOracleIRStepsAfterResolution,
  resumeOracleIrPendingCompoundStepsFromState,
  processPendingOracleIrCompoundResumeOnContext,
} from './oracleIrServerZoneSyncCompoundResume.js';
export {
  maybeResumeOracleIRStepsAfterResolution,
  resumeOracleIrPendingCompoundStepsFromState,
  processPendingOracleIrCompoundResumeOnContext,
} from './oracleIrServerZoneSyncCompoundResume.js';

type MutableOracleIRExecutionResult = {
  -readonly [K in keyof OracleIRExecutionResult]: OracleIRExecutionResult[K];
};

export {
  buildShadowProbeContext,
  hydrateOracleIRPlayerZonesFromContext,
  snapshotGraveyardCardIds,
  syncOracleIRPlayerZonesToContext,
  syncAllOracleIRPlayerZonesAfterResolution,
};
export { applyMillReplacementEffectsToSteps };
export { applyOracleIRStepsOnServer };
export {
  extractOracleIrSelectionIds,
  maybeApplyOracleIrChoiceStepFromResolution,
  resumeOracleIRRemainingStepsFromResolution,
  resumeOracleIRStepWithChoiceFromResolution,
  resumeOracleIRUnlessDiscardsFromResolution,
  resumeOracleIRUnlessPayFromResolution,
};
export {
  parseAnyPlayerMayPaymentJson,
  resumeAnyPlayerMayAfterChoice,
  maybeQueueAnyPlayerMayPaymentSelection,
  resolveOracleIrAnyPlayerMayPaymentSelectionFromResolution,
};

export function resolveOracleIrOptionalPaymentPromptFromResolution(
  ctx: GameContext,
  params: {
    step: any;
    choiceId: string;
    cancelled: boolean;
  },
): boolean {
  const step = params.step;
  const stepData = (step && typeof step === 'object') ? step as Record<string, unknown> : {};
  if (stepData.optionalPaymentPrompt !== true) return false;
  if (
    stepData.oracleIrUnlessPayChoice !== true
    && stepData.oracleIrOptionalPayManaChoice !== true
    && stepData.oracleIrOptionalMayChoice !== true
    && stepData.oracleIrUnlessDiscardsChoice !== true
    && stepData.oracleIrUnlessSacrificesChoice !== true
    && stepData.oracleIrAnyPlayerMayChoice !== true
    && stepData.oracleIrRepeatProcessChoice !== true
  ) {
    return false;
  }

  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown') return false;

  const state = (ctx as any).state;
  clearAnsweredPlayerChoiceGaps(state, stepData);

  const playerId = String(stepData.playerId || step?.playerId || '').trim() as PlayerID;
  const choiceId = String(params.choiceId || '').trim();
  const payChoiceId = String(stepData.optionalPaymentPayChoiceId || 'pay').trim();
  const choiceManaAmount = choiceId.startsWith('pay:') ? choiceId.slice(4) : '';
  const paid = !params.cancelled && (choiceId === payChoiceId || choiceId === 'pay' || Boolean(choiceManaAmount));

  if (paid && String(stepData.optionalPaymentValidationKind || '') === 'mana') {
    const manaCost = String(choiceManaAmount || stepData.optionalPaymentManaCost || stepData.manaCost || '').trim();
    if (manaCost) {
      const sourcePayment = payManaCostWithAvailableSources((ctx as any).state, playerId, manaCost);
      // The resumed unless_pays_mana step charges the pool itself: float what the sources paid so it is charged once.
      if (sourcePayment.ok && stepData.oracleIrUnlessPayChoice === true && stepData.oracleIrUnlessPayKind !== 'life') {
        const unlessPool = (ctx as any).state?.manaPool?.[playerId];
        if (unlessPool) {
          for (const [key, amount] of Object.entries(sourcePayment.consumed || {})) unlessPool[key] = Number(unlessPool[key] || 0) + Number(amount || 0);
        }
      }
    }
  }

  if (
    paid
    && (
      String(stepData.optionalPaymentValidationKind || '') === 'life'
      || stepData.oracleIrUnlessPayKind === 'life'
    )
  ) {
    const lifeAmount = Number(stepData.optionalPaymentLifeAmount || 0);
    if (Number.isFinite(lifeAmount) && lifeAmount > 0 && !(ctx as any).isReplaying) {
      applyOracleIrOptionalLifePayment(state, playerId, lifeAmount);
      try {
        queuePayLifeTriggers(ctx, playerId, lifeAmount, {
          sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
          sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || 'Oracle IR life payment').trim()
            || 'Oracle IR life payment',
        });
      } catch {
        // best-effort
      }
    }
  }

  if (stepData.oracleIrUnlessSacrificesChoice === true) {
    tryHandleUnlessSacrificeBatchChoice(ctx, stepData, choiceId);
    return true;
  }

  if (stepData.oracleIrAnyPlayerMayChoice === true) {
    let anySteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(String(stepData.oracleIrAnyPlayerMayStepsJson || '[]'));
      anySteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
    } catch {
      anySteps = [];
    }
    const declined = Array.isArray(stepData.oracleIrAnyPlayerMayDeclinedIds)
      ? [...(stepData.oracleIrAnyPlayerMayDeclinedIds as string[])].map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const candidates = Array.isArray(stepData.oracleIrAnyPlayerMayCandidateIds)
      ? [...(stepData.oracleIrAnyPlayerMayCandidateIds as string[])].map((id) => String(id || '').trim()).filter(Boolean)
      : [];

    const controller = String(stepData.oracleIrControllerId || playerId).trim() as PlayerID;
    const sourceId = String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined;
    const sourceName = String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined;
    const targetSpellId = String(stepData.oracleIrTargetSpellId || '').trim() || undefined;

    if (paid) {
      const base = {
        controller,
        sourceId,
        sourceName,
        targetSpellId,
        anySteps,
        declined,
        candidates,
        payment: parseAnyPlayerMayPaymentJson(stepData.oracleIrAnyPlayerMayPaymentJson),
      };
      if (maybeQueueAnyPlayerMayPaymentSelection(ctx, state, stepData, playerId, base)) {
        return true;
      }
      resumeAnyPlayerMayAfterChoice(ctx, {
        controller,
        sourceId,
        sourceName,
        targetSpellId,
        steps: anySteps,
        playerId,
        paid: true,
        declined,
      });
      return true;
    }

    resumeAnyPlayerMayAfterChoice(ctx, {
      controller,
      sourceId,
      sourceName,
      targetSpellId,
      steps: anySteps,
      playerId,
      paid: false,
      declined,
    });
    return true;
  }

  if (paid) {
    if (stepData.oracleIrUnlessPayChoice === true) {
      let unlessSteps: OracleEffectStep[] = [];
      try {
        const parsed = JSON.parse(String(stepData.oracleIrUnlessPayStepsJson || '[]'));
        unlessSteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
      } catch {
        unlessSteps = [];
      }
      if (unlessSteps.length > 0) {
        resumeOracleIRUnlessPayFromResolution(ctx, {
          controller: String(stepData.oracleIrControllerId || playerId).trim() as PlayerID,
          sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
          sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined,
          steps: unlessSteps,
          unlessPayKind: stepData.oracleIrUnlessPayKind === 'life' ? 'life' : 'mana',
          choice: 'pay',
          targetSpellId: String(stepData.oracleIrTargetSpellId || '').trim() || undefined,
          targetPermanentId: String(stepData.oracleIrTargetPermanentId || '').trim() || undefined,
          unlessPaysManaAmount: String(choiceManaAmount || stepData.optionalPaymentManaCost || '').trim() || undefined,
        });
      }
    } else if (stepData.oracleIrRepeatProcessChoice === true) {
      let choiceSteps: OracleEffectStep[] = [];
      try {
        const parsed = JSON.parse(String(stepData.oracleIrChoiceStepJson || '[]'));
        choiceSteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
      } catch {
        choiceSteps = [];
      }
      resumeOracleIRRepeatProcessFromResolution(ctx, {
        controller: String(stepData.oracleIrControllerId || playerId).trim() as PlayerID,
        sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
        sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined,
        steps: choiceSteps,
        choice: 'repeat',
      });
    } else if (stepData.oracleIrOptionalMayChoice === true) {
      let choiceSteps: OracleEffectStep[] = [];
      try {
        const parsed = JSON.parse(String(stepData.oracleIrChoiceStepJson || '[]'));
        choiceSteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
      } catch {
        choiceSteps = [];
      }
      if (choiceSteps.length > 0) {
        const lifeAlreadyPaid =
          String(stepData.optionalPaymentValidationKind || '') === 'life'
          && Number(stepData.optionalPaymentLifeAmount || 0) > 0;
        const resumeSteps = choiceSteps
          .filter((choiceStep) => !(lifeAlreadyPaid && choiceStep.kind === 'lose_life'))
          .map((choiceStep) => (
            choiceStep.kind === 'lose_life' && (choiceStep as { optional?: boolean }).optional === true
              ? { ...choiceStep, optional: false }
              : choiceStep
          ));
        let deferredDiscard = false;
        if (resumeSteps.length > 0) {
          const choiceResult = resumeOracleIRStepWithChoiceFromResolution(ctx, {
            controller: String(stepData.oracleIrControllerId || playerId).trim() as PlayerID,
            sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
            sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined,
            steps: resumeSteps,
            allowOptional: true,
            ...(Number.isFinite(Number(stepData.oracleIrXValue))
              ? { xValue: Number(stepData.oracleIrXValue) }
              : {}),
          });
          // "You may discard a land card. If you do, ..." The card choice still
          // has to happen. That discard prompt resumes the follow-up. Running it
          // here as well creates the token twice.
          deferredDiscard = (choiceResult?.skippedSteps || []).some((choiceStep) => choiceStep.kind === 'discard')
            || (choiceResult?.automationGaps || []).some((gap) => String(gap.stepKind || '') === 'discard');
        }
        if (!deferredDiscard) {
          maybeResumeOracleIRStepsAfterResolution(ctx, step);
        }
      }
    } else if (stepData.oracleIrUnlessDiscardsChoice === true) {
      let unlessDiscardsSteps: OracleEffectStep[] = [];
      try {
        const parsed = JSON.parse(String(stepData.oracleIrUnlessDiscardsStepsJson || '[]'));
        unlessDiscardsSteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
      } catch {
        unlessDiscardsSteps = [];
      }
      if (unlessDiscardsSteps.length > 0) {
        resumeOracleIRUnlessDiscardsFromResolution(ctx, {
          controller: String(stepData.oracleIrControllerId || playerId).trim() as PlayerID,
          sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
          sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined,
          steps: unlessDiscardsSteps,
          choice: 'discard',
        });
      }
    } else {
      maybeResumeOracleIRStepsAfterResolution(ctx, step);
    }
  } else if (stepData.oracleIrUnlessDiscardsChoice === true) {
    let unlessDiscardsSteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(String(stepData.oracleIrUnlessDiscardsStepsJson || '[]'));
      unlessDiscardsSteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
    } catch {
      unlessDiscardsSteps = [];
    }
    if (unlessDiscardsSteps.length > 0) {
      resumeOracleIRUnlessDiscardsFromResolution(ctx, {
        controller: String(stepData.oracleIrControllerId || playerId).trim() as PlayerID,
        sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
        sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined,
        steps: unlessDiscardsSteps,
        choice: 'decline',
      });
    }
  } else if (stepData.oracleIrUnlessPayChoice === true) {
    let unlessSteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(String(stepData.oracleIrUnlessPayStepsJson || '[]'));
      unlessSteps = Array.isArray(parsed) ? parsed as OracleEffectStep[] : [];
    } catch {
      unlessSteps = [];
    }
    if (unlessSteps.length > 0) {
      resumeOracleIRUnlessPayFromResolution(ctx, {
        controller: String(stepData.oracleIrControllerId || playerId).trim() as PlayerID,
        sourceId: String(stepData.oracleIrSourceId || stepData.sourceId || '').trim() || undefined,
        sourceName: String(stepData.oracleIrSourceName || stepData.sourceName || '').trim() || undefined,
        steps: unlessSteps,
        unlessPayKind: stepData.oracleIrUnlessPayKind === 'life' ? 'life' : 'mana',
        choice: 'decline',
        targetSpellId: String(stepData.oracleIrTargetSpellId || '').trim() || undefined,
        targetPermanentId: String(stepData.oracleIrTargetPermanentId || '').trim() || undefined,
      });
    }
  } else if (stepData.oracleIrOptionalMayChoice === true) {
    // "You may pay. If you do, ?" ? declining the payment must not run the follow-up.
    if (stepData.optionalPaymentPrompt !== true) {
      maybeResumeOracleIRStepsAfterResolution(ctx, step);
    }
  } else if (stepData.copyTriggeredAbilityDeclineEvent === true) {
    appendCopyTriggeredAbilityResolveEvent(ctx, {
      sourceId: String(stepData.copyTriggeredAbilitySourceId || stepData.sourceId || '').trim() || undefined,
      sourceName: String(stepData.sourceName || 'Ability').trim() || 'Ability',
      controllerId: String(stepData.oracleIrControllerId || playerId).trim() || undefined,
      paid: false,
      manaCost: String(stepData.optionalPaymentManaCost || '').trim() || undefined,
      triggerStackItemId: String(stepData.copyTriggeredAbilityTriggerStackItemId || '').trim() || undefined,
      triggeringStackItemId: String(stepData.copyTriggeredAbilityTriggeringStackItemId || '').trim() || undefined,
    });
  }

  if (state) {
    syncAllOracleIRPlayerZonesAfterResolution(ctx);
  }

  if (typeof (ctx as any).bumpSeq === 'function') {
    (ctx as any).bumpSeq();
  }

  return true;
}


