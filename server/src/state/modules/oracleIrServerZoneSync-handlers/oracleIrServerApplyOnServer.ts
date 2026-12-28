// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerApplyOnServer.ts
// Origin parent: server/src/state/modules/oracleIrServerZoneSync.ts
// Cluster moved: applyOracleIRStepsOnServer.
// Public entry symbols: applyOracleIRStepsOnServer.
// Sacrifice prompts are reached through oracleIrServerApplyDeps (bound by the parent).
// Must not import oracleIrServerZoneSync.ts or the handlers index.

import type { PlayerID } from '../../../../../shared/src/index.js';
import { reportHookFailure } from '../../../../../shared/src/hookFailureReporter.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import {
  applyOracleIRStepsToGameState,
  type OracleIRExecutionContext,
  type OracleIRExecutionOptions,
  type OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import type { OracleIRTransitionHaltState } from '../../../../../rules-engine/src/oracleIRExecutionTypes.js';
import { createEmptyStepLedger } from '../../../../../rules-engine/src/oracleIRStepLedger.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager } from '../../resolution/index.js';
import { debug } from '../../../utils/debug.js';
import {
  snapshotDamageShields,
  snapshotPlayerCounterTotals,
  snapshotPlayerLifeTotals,
  snapshotPlayerManaPools,
} from '../../effects/effectProgramReplayMutationPersistence.js';
import { snapshotBattlefieldPermanentReplayPatches } from '../../effects/battlefieldPermanentReplayPersistence.js';
import { persistOracleIrApplyReplayDiffs } from './oracleIrServerApplyReplayDiffPersist.js';
import { queueTopLibraryChoicePromptsFromOracleIRResult } from '../oracleIrServerScrySurveilPromptUtils.js';
import { queueBlightChoicePromptsFromOracleIRResult } from '../oracleIrServerBlightPromptUtils.js';
import { isOracleIrTriggerPrimaryEnabled } from '../oracleIrTriggerExecution.js';
import { processSpellCounteredTriggers } from '../spellCounteredTriggerUtils.js';
import { emitTriggersAfterOracleIRApply, snapshotBattlefieldForTriggerEmission } from '../oracleIrPostApplyTriggerEmission.js';
import { processDrawTriggers } from '../zones.js';
import { queueCopySpellStackPushFromOracleIRResult, queueCastableCopiedSpellPromptsFromOracleIRResult } from '../oracleIrServerCopySpellSync.js';
import { resyncPreparedExileCopiesWithControllers } from '../prepared.js';
import { syncControlFromRegistry } from '../continuousEffectRegistry.js';
import { queueClassLevelUpsSinceGating } from '../triggerStateAndLevelEmitters.js';
import { queueFreshDieRollTriggers } from '../triggers/playLandSaddleDieRollHooks.js';
import { prepareIrEventWatchers, finalizeIrEventWatchers } from '../triggers/irEventWatchers.js';
import { queueEachPlayerCounterPlacementPromptsFromOracleIRResult } from '../triggerCounterPlacementPromptUtils.js';
import { bridgeGameStateOracleEffectsAfterOracleIR } from '../triggerGameStateOracleBridgeUtils.js';
import { bridgeCreatedTokenEtbTriggersAfterOracleIR } from '../triggerOracleIrTokenEtbBridge.js';
import { bridgeEnteredPermanentEtbTriggersAfterOracleIR } from '../triggerOracleIrPermanentEtbBridge.js';
import { prepareChaosResolutionZoneTriggersAfterOracleIR } from '../oracleIrChaosResolutionTriggerHold.js';
import { collectLegalRetargetCandidatesForStackItem } from '../oracleIrRetargetLegalTargets.js';
import { applyOracleIrSpellLifelinkGain } from '../spellLifelinkGrant.js';
import { getCurrentPowerToughness } from '../currentPowerToughness.js';
import { queueBattlefieldEntryReplacementPromptsAfterOracleIR } from '../oracleIrBattlefieldEntryPrompts.js';
import { queueOracleIrReflexiveWhenYouDoFollowups } from '../triggerReflexiveWhenYouDoQueueUtils.js';
import { queuePendingPreventionFollowUps } from '../preventionFollowUpQueue.js';
import { queueOracleIrReflexiveSacrificeDamageFollowups } from '../triggerReflexiveSacrificeDamageQueueUtils.js';
import { syncDerivedContinuousEffects } from '../staticEffectSpec.js';
import { recalculatePlayerEffects } from '../game-state-effects.js';
import { mirrorGraveyardCastingPermissionsToDurable } from '../graveyard-permissions.js';
import { syncCastingModifierGrantsFromOracleIRResult } from '../casting-modifiers.js';
import {
  createOracleIRServerExecutionBridge,
  drainPendingOpponentDamageMills,
  queueOracleIrDeferredReplacementPrompts,
  readAppliedStepKindsFromState,
  readStepLedgerFromState,
} from '../oracleIrTransitionPipeline.js';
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
} from './oracleIrServerPostExecutionStateSync.js';
import {
  queueLookChooseChoicePromptsFromOracleIRResult,
  queueSearchLibraryChoicePromptsFromOracleIRResult,
  queueChoosePileChoicePromptsFromOracleIRResult,
} from './oracleIrServerLibrarySearchLookChoosePilePrompts.js';
import {
  queueJoinForcesPromptsFromOracleIRResult,
  queueTemptingOfferPromptsFromOracleIRResult,
  queueVotePromptsFromOracleIRResult,
} from './oracleIrServerVoteJoinForcesPrompts.js';
import { queueChoiceFamilyPromptsFromOracleIRResult } from './oracleIrServerChoiceFamilyPrompts.js';
import { queueActionLikeResidualPromptsFromOracleIRResult } from './oracleIrServerActionLikeResidualPrompts.js';
import {
  queueTapMatchingPermanentsChoicePromptsFromOracleIRResult,
  queueTapOrUntapChoicePromptsFromOracleIRResult,
} from './oracleIrServerTapUntapChoicePrompts.js';
import {
  queueExploreChoicePromptsFromOracleIRResult,
  queuePopulateChoicePromptsFromOracleIRResult,
  queueChangeTargetChoicePromptsFromOracleIRResult,
} from './oracleIrServerExplorePopulateChangeTargetPrompts.js';
import {
  queueRepeatedZoneDraftChoicePromptFromOracleIRResult,
  queueSeparateIntoPilesPromptsFromOracleIRResult,
  bridgeLibraryChaosExchangeFromOracleIRResult,
} from './oracleIrServerZoneDraftPilesChaosPrompts.js';
import { queueWarpWorldChoicePromptsFromOracleIRResult } from './oracleIrServerWarpWorldChoicePrompts.js';
import { queueCoinIgnoreOnePromptsFromOracleIRResult } from './oracleIrServerCoinIgnoreOnePrompts.js';
import { queueDieRollAgainPromptFromOracleIRResult } from './oracleIrServerDieRollAgainPrompts.js';
import { queueChooseDieResultPromptFromOracleIRResult } from './oracleIrServerChooseDieResultPrompts.js';
import {
  queueCopyPermanentChoicePromptsFromOracleIRResult,
  queueMoveZoneChoicePromptsFromOracleIRResult,
  queueMoveZoneDestinationChoicePromptsFromOracleIRResult,
} from './oracleIrServerCopyPermanentMoveZonePrompts.js';
import {
  syncGraveyardCastFreeExilePermissionsFromOracleIR,
  syncImpulseExilePlayPermissionsToState,
  queueChooseOneImpulseExilePlayPromptsFromOracleIRResult,
  queueDiscoverCastOrHandPromptsFromOracleIRResult,
} from './oracleIrServerImpulseDiscoverGyPermissionPrompts.js';
import { queueDuringResolutionShareTypeCastPromptFromOracleIRResult } from './oracleIrServerImpulseDuringResolutionCastPrompts.js';
import { queueRevealedLibraryCastPromptsFromOracleIRResult } from './oracleIrServerRevealedLibraryCastPrompts.js';
import { queueOptionalStepChoicePromptsFromOracleIRResult } from './oracleIrServerOptionalStepChoicePrompts.js';
import {
  persistUnqueuedPendingContinuationFromOracleIRResult,
  syncNextSpellCostReductionFromOracleIRResult,
} from './oracleIrServerPendingContinuationAndCostReduction.js';
import { queueUnlessPayChoicePromptsFromOracleIRResult } from './oracleIrServerUnlessPayChoicePrompts.js';
import { queueUnlessSacrificeChoicePromptsFromOracleIRResult } from './oracleIrServerUnlessSacrificeChoicePrompts.js';
import { queueRepeatProcessChoicePromptsFromOracleIRResult } from './oracleIrServerRepeatProcessChoicePrompts.js';
import { snapshotDelayedTriggerIds } from '../oracleIrDelayedTriggerReplayPersistence.js';
import {
  queueAddManaChoicePromptsFromOracleIRResult,
  queueAddCounterTargetSelectionPromptsFromOracleIRResult,
  queueCounterDistributionPromptsFromOracleIRResult,
} from './oracleIrServerManaCounterChoicePrompts.js';
import {
  queueConniveChoicePromptsFromOracleIRResult,
  queuePlayerChoicePromptsFromOracleIRResult,
  syncIrPendingDiscardFromOracleIRResult,
} from './oracleIrServerConnivePlayerChoicePrompts.js';
import {
  queueControllerMayPutLandFromHandPromptsFromOracleIRResult,
  queueEachPlayerMayPutLandFromHandPromptsFromOracleIRResult,
  queueBothPlayersMayPutPermanentFromHandPromptsFromOracleIRResult,
} from './oracleIrServerLandFromHandPrompts.js';
import {
  queueDiscardChoicePromptsFromOracleIRResult,
  queueProliferateChoicePromptsFromOracleIRResult,
} from './oracleIrServerDiscardProliferatePrompts.js';
import {
  queueRedistributeLifeTotalsPromptsFromOracleIRResult,
  queueFlipCoinLifeStakesPromptsFromOracleIRResult,
} from './oracleIrServerLifeFlipCoinPrompts.js';
import { queueChooseNumberPromptsFromOracleIRResult } from './oracleIrServerChooseNumberPrompts.js';
import {
  enrichBattlefieldTokenImages,
  repairNamelessBattlefieldCards,
  hydrateOracleIRPlayerZonesFromContext,
  snapshotGraveyardCardIds,
  snapshotExileCardIds,
  bridgeScheduleDelayedDrawAtNextUpkeepFromOracleIRResult,
  bridgeScheduleDelayedFlickerReturnsFromOracleIRResult,
  syncAllOracleIRPlayerZonesAfterResolution,
} from './oracleIrServerZoneHydrateDelayedBridges.js';
import {
  snapshotBattlefieldControllers,
  snapshotBattlefieldCounters,
  syncCounterReplacementEffectsAfterOracleIR,
  syncPreparedCopiesAfterBattlefieldControllerChanges,
  syncPreparedCopiesFromControlChangeEffects,
  normalizeOracleIrControlChangeEffectsForServer,
  applyMillReplacementEffectsToSteps,
} from './oracleIrServerMillCounterPreparedSync.js';
import { queueSacrificeChoicePromptsFromOracleIRResult } from './oracleIrServerApplyDeps.js';
import { queueHandCardToLibraryChoicePromptsFromOracleIRResult } from './oracleIrServerHandCardToLibraryPrompts.js';
import { queueHandCardToExileChoicePromptsFromOracleIRResult } from './oracleIrServerHandCardToExilePrompts.js';
import { queueExileFromHandDifferencePromptsFromOracleIRResult } from './oracleIrServerExileFromHandDifferencePrompts.js';
import { queueImpulseExileTargetPlayerPromptsFromOracleIRResult } from './oracleIrServerImpulseTargetPlayerPrompts.js';

export function applyOracleIRStepsOnServer(
  ctx: GameContext,
  state: any,
  steps: readonly OracleEffectStep[],
  irCtx: OracleIRExecutionContext,
  options: OracleIRExecutionOptions,
  params?: {
    controller?: PlayerID;
    targetPlayerId?: PlayerID;
    applyMillReplacements?: boolean;
    triggerItem?: any;
    sourceItem?: any;
    oracleText?: string;
    compoundResume?: boolean;
  },
): OracleIRExecutionResult {
  hydrateOracleIRPlayerZonesFromContext(ctx, state);
  const gameId = String((ctx as any).gameId || 'unknown');
  const graveyardBefore = snapshotGraveyardCardIds(state);
  const exileBefore = snapshotExileCardIds(state);
  const controllersBefore = snapshotBattlefieldControllers(state);
  const countersBefore = snapshotBattlefieldCounters(state);
  const delayedTriggerIdsBefore = snapshotDelayedTriggerIds(state);
  const lifeBefore = snapshotPlayerLifeTotals(state);
  const shieldsBefore = snapshotDamageShields(state);
  const playerCountersBefore = snapshotPlayerCounterTotals(state);
  const manaBefore = snapshotPlayerManaPools(state);
  const permanentPatchesBefore = snapshotBattlefieldPermanentReplayPatches(state);
  const triggerEmissionBefore = snapshotBattlefieldForTriggerEmission(state);
  const stackBeforeCounter = Array.isArray((state as any).stack)
    ? ((state as any).stack as any[]).map((item) => ({
        id: String(item?.id || ''),
        type: String(item?.type || ''),
        controller: String(item?.controller || ''),
        cardName: String(item?.card?.name || item?.name || 'spell'),
      }))
    : [];

  const controller = (params?.controller || irCtx.controllerId) as PlayerID;
  const adjustedSteps = params?.applyMillReplacements === false
    ? [...steps]
    : applyMillReplacementEffectsToSteps(
        ctx,
        [...steps],
        controller,
        params?.targetPlayerId,
        state,
        irCtx,
      );

  const stepLedger = createEmptyStepLedger(
    irCtx.stepLedger ?? readStepLedgerFromState(state),
  );
  const appliedStepKinds = irCtx.appliedStepKinds
    ? new Map(irCtx.appliedStepKinds)
    : readAppliedStepKindsFromState(state);
  const transitionHaltState: OracleIRTransitionHaltState = irCtx.transitionHaltState ?? {
    halted: false,
    deferred: [],
  };
  const serverBridge = createOracleIRServerExecutionBridge({
    state,
    ledger: stepLedger,
    interactivePlayerChoices: irCtx.interactivePlayerChoices ?? true,
    haltState: transitionHaltState,
    ctx,
  });
  const deferOptionalLookChoices = irCtx.deferOptionalLookChoices ?? (
    gameId !== 'unknown'
    && !(ctx as any).isReplaying
    && (
      Boolean((ctx as any).io)
      || isOracleIrTriggerPrimaryEnabled()
      || irCtx.interactivePlayerChoices !== false
    )
  );
  const deferOptionalGrantGraveyardChoices = deferOptionalLookChoices;
  const deferOptionalPerPlayerChoices = deferOptionalLookChoices;

  const libraryCountsBeforeDrawHook: Record<string, number> = {};
  for (const player of ((state as any)?.players || [])) {
    const pid = String(player?.id || '').trim();
    if (!pid) continue;
    const fromPlayer = Array.isArray(player?.library) ? player.library.length : null;
    const fromCtx = typeof (ctx as any)?.libraries?.get === 'function'
      ? Number(((ctx as any).libraries.get(pid) || []).length)
      : null;
    libraryCountsBeforeDrawHook[pid] = Number.isFinite(fromPlayer as any)
      ? Number(fromPlayer)
      : (Number.isFinite(fromCtx as any) ? Number(fromCtx) : 0);
  }

  // Filled by the IR counter commit for every permanent whose placement already ran
  // through the counter modifiers, so the post-IR sync does not apply them again.
  const counterModifiersAppliedTo = new Set<string>();
  const irEvents = prepareIrEventWatchers(adjustedSteps);
  const result = applyOracleIRStepsToGameState(state, irEvents.steps, {
    ...irCtx,
    counterModifiersAppliedTo,
    stepLedger,
    appliedStepKinds,
    transitionHaltState,
    interactivePlayerChoices: irCtx.interactivePlayerChoices ?? true,
    deferOptionalLookChoices,
    deferOptionalGrantGraveyardChoices,
    deferOptionalPerPlayerChoices,
    deferStackSpellCopiesToServer: true,
    serverBridge,
    collectLegalRetargetCandidates: (gameState, spell, targetingPlayerId) =>
      collectLegalRetargetCandidatesForStackItem(gameState, spell, targetingPlayerId),
    // Fight / bite / "equal to its power": current P/T exactly as the battlefield shows it.
    resolveCurrentPowerToughness: (gameState, permanent) => getCurrentPowerToughness(permanent, gameState),
  }, {
    ...options,
    haltOnPlayerChoiceRequired: options.haltOnPlayerChoiceRequired ?? true,
  });
  Object.assign(state, result.state);
  // Mills from prevented-and-replaced damage (Mindskinner) run against the live state, after the swap.
  drainPendingOpponentDamageMills(ctx);
  normalizeOracleIrControlChangeEffectsForServer(state);
  // Controller is derived from the registry (latest timestamp wins); prepared copies resync from controllersBefore below.
  syncControlFromRegistry(state);
  // "When this Class becomes level N" (Level N abilities resolve through IR).
  try { queueClassLevelUpsSinceGating(ctx); } catch { /* best-effort */ }
  // Die-roll result triggers for rolls made by spells and abilities (each roll is queued once).
  try { queueFreshDieRollTriggers(ctx); } catch { /* best-effort */ }
  // Connive triggers, regeneration riders, and leaves-this-turn watchers.
  try { finalizeIrEventWatchers(ctx, irEvents.steps, irEvents.pending, irCtx, result); } catch { /* best-effort */ }
  try {
    const warpWorldLog = (result.log || []).filter((line) =>
      /shuffled \d+ owned permanent|Skipped owned-permanents shuffle|Skipped reveal-top|reveals |put \d+ revealed|revealed-this-way remainder/i
        .test(String(line || ''))
    );
    if (warpWorldLog.length > 0) {
      debug(2, '[oracleIR] Warp World apply', {
        lastMovedCountByPlayer: result.lastMovedCountByPlayer || null,
        pendingKinds: (result.pendingContinuationSteps || []).map((step) => String((step as any)?.kind || '')),
        skippedKinds: (result.skippedSteps || []).map((step) => String((step as any)?.kind || '')),
        log: warpWorldLog,
      });
    }
  } catch {
    // diagnostic only
  }
  try {
    // Fire "whenever you draw" triggers for IR draws (Temple Bell, Kynaios, etc.).
    // Turn-based draws already go through zones.draw*; IR commits previously skipped this.
    if (!(ctx as any).isReplaying) {
      const drawStepsApplied = (result.appliedSteps || []).some((step: any) => step?.kind === 'draw');
      if (drawStepsApplied) {
        for (const player of ((state as any)?.players || [])) {
          const pid = String(player?.id || '').trim();
          if (!pid) continue;
          const before = Number(libraryCountsBeforeDrawHook[pid] || 0);
          const afterPlayer = Array.isArray(player?.library) ? player.library.length : null;
          const afterCtx = typeof (ctx as any)?.libraries?.get === 'function'
            ? Number(((ctx as any).libraries.get(pid) || []).length)
            : null;
          const after = Number.isFinite(afterPlayer as any)
            ? Number(afterPlayer)
            : (Number.isFinite(afterCtx as any) ? Number(afterCtx) : before);
          const drawn = Math.max(0, before - after);
          if (drawn > 0) {
            processDrawTriggers(ctx, pid as any, drawn);
          }
        }
      }
    }
    const counterSpellApplied = (result.appliedSteps || []).some((step) => step?.kind === 'counter_spell');
    if (counterSpellApplied && !(ctx as any).isReplaying) {
      const stackAfterIds = new Set(
        (Array.isArray((state as any).stack) ? (state as any).stack : [])
          .map((item: any) => String(item?.id || '').trim())
          .filter(Boolean),
      );
      for (const before of stackBeforeCounter) {
        if (!before.id || stackAfterIds.has(before.id)) continue;
        const wasSpell = !before.type || before.type === 'spell';
        if (!wasSpell) continue;
        processSpellCounteredTriggers(ctx, {
          counteringControllerId: String(controller || ''),
          counteredControllerId: before.controller,
          counteredStackItemId: before.id,
          counteredCardName: before.cardName,
          counteringSourceName: String(irCtx.sourceName || '').trim() || 'Counter',
          counteredWasSpell: true,
        });
      }
    }
  } catch (err) {
    reportHookFailure('oracle-ir.trigger-emission', err, { source: 'oracleIrServerApplyOnServer' });
    // best-effort — do not fail IR resolution for trigger emission
  }
  applyOracleIrSpellLifelinkGain(ctx, result, triggerEmissionBefore, { controller: String(controller || ''), sourceId: String(irCtx?.sourceId || ''), sourceItem: params?.sourceItem });
  try {
    emitTriggersAfterOracleIRApply(ctx, state, result, triggerEmissionBefore, {
      controller: String(controller || ''),
      sourcePermanentId: String(irCtx?.sourceId || ''),
    });
  } catch (err) {
    reportHookFailure('oracle-ir.trigger-emission', err, { source: 'oracleIrServerApplyOnServer' });
    // best-effort — do not fail IR resolution for trigger emission
  }
  syncGraveyardCastFreeExilePermissionsFromOracleIR(state, adjustedSteps, result, irCtx);
  mirrorGraveyardCastingPermissionsToDurable(state);
  syncCastingModifierGrantsFromOracleIRResult(
    state,
    controller,
    String(irCtx.sourceName || '').trim() || undefined,
    result,
    params?.triggerItem ?? params?.sourceItem,
  );
  syncNextSpellCostReductionFromOracleIRResult(state as any, params.controller, result, irCtx);

  queueOracleIrDeferredReplacementPrompts(ctx, transitionHaltState, {
    controller: String(controller),
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    sourceOracle: String(
      params?.oracleText
      || params?.triggerItem?.card?.oracle_text
      || params?.sourceItem?.card?.oracle_text
      || '',
    ).trim() || undefined,
    continuationSteps: result.pendingContinuationSteps,
  });
  repairNamelessBattlefieldCards(state);
  enrichBattlefieldTokenImages(state);
  syncDerivedContinuousEffects(state);
  try {
    recalculatePlayerEffects(ctx);
  } catch {
    // best-effort: extra land play / top-of-library caches after IR zone moves
  }
  syncCounterReplacementEffectsAfterOracleIR(ctx, state, countersBefore, counterModifiersAppliedTo);
  syncAllOracleIRPlayerZonesAfterResolution(ctx, {
    graveyardBefore,
    // emitTriggersAfterOracleIRApply already queued "a player mills" triggers.
    skipProcessMillTriggers: true,
  });
  syncImpulseExilePlayPermissionsToState(state);
  bridgeScheduleDelayedFlickerReturnsFromOracleIRResult(ctx, state, result, exileBefore, {
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
  });
  bridgeScheduleDelayedDrawAtNextUpkeepFromOracleIRResult(ctx, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    state,
    irCtx,
    stackBefore: stackBeforeCounter,
  });
  const resolutionQueueStepsBefore = gameId && gameId !== 'unknown' && !(ctx as any).isReplaying
    ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
    : 0;
  const queueOracleIrResolutionPrompts = () => {
  const resolutionTriggerItem = params?.triggerItem ?? params?.sourceItem;
  queueTopLibraryChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueSacrificeChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    targetPlayerId: params?.targetPlayerId,
    triggerItem: resolutionTriggerItem,
  });
  queueUnlessPayChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    triggerItem: resolutionTriggerItem,
  });
  queueUnlessSacrificeChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueRepeatProcessChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    steps,
  });
  queueDiscardChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  syncIrPendingDiscardFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    irCtx,
  });
  queueConniveChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueAddManaChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueAddCounterTargetSelectionPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueCounterDistributionPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueEachPlayerCounterPlacementPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
  });
  bridgeGameStateOracleEffectsAfterOracleIR(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
    effectText: String(params?.oracleText || adjustedSteps.map((step) => String((step as any).raw || '')).filter(Boolean).join(' ')),
  });
  const chaosZoneHold = prepareChaosResolutionZoneTriggersAfterOracleIR(
    ctx,
    state,
    result,
    triggerEmissionBefore,
  );
  // As-enters replacements (shock pay-2-life, check/reveal, color/copy) apply as
  // the permanent is entering — even while Warp World holds when-enters triggers.
  queueBattlefieldEntryReplacementPromptsAfterOracleIR(
    ctx,
    state,
    new Set(triggerEmissionBefore.permanents.keys()),
  );
  if (!chaosZoneHold.skipLiveEtb) {
    bridgeCreatedTokenEtbTriggersAfterOracleIR(ctx, state, result);
    bridgeEnteredPermanentEtbTriggersAfterOracleIR(
      ctx,
      state,
      new Set(triggerEmissionBefore.permanents.keys()),
    );
  }
  queueOracleIrReflexiveWhenYouDoFollowups(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
    battlefieldIdsBefore: new Set(triggerEmissionBefore.permanents.keys()),
  });
  queueOracleIrReflexiveSacrificeDamageFollowups(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
  });
  queuePendingPreventionFollowUps(ctx, state);
  queuePlayerChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    triggerItem: resolutionTriggerItem,
  });
  queueJoinForcesPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueTemptingOfferPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueVotePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueChoiceFamilyPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    item: params?.sourceItem || params?.triggerItem,
    card: params?.sourceItem?.card,
    effectiveCard: params?.sourceItem?.card || { name: irCtx.sourceName },
  });
  queueMoveZoneChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueMoveZoneDestinationChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueHandCardToLibraryChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueHandCardToExileChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueExileFromHandDifferencePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueImpulseExileTargetPlayerPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueChooseOneImpulseExilePlayPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
  });
  queueDiscoverCastOrHandPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
  });
  queueDuringResolutionShareTypeCastPromptFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueRevealedLibraryCastPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
  });
  queueCastableCopiedSpellPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
  });
  queueOptionalStepChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    triggerItem: resolutionTriggerItem,
  });
  queueEachPlayerMayPutLandFromHandPromptsFromOracleIRResult(ctx, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
  });
  queueControllerMayPutLandFromHandPromptsFromOracleIRResult(ctx, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
  });
  queueBothPlayersMayPutPermanentFromHandPromptsFromOracleIRResult(ctx, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    triggerItem: resolutionTriggerItem,
    irCtx,
  });
  queueProliferateChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueFlipCoinLifeStakesPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueChooseNumberPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueRedistributeLifeTotalsPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueBlightChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queuePopulateChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueExploreChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueLookChooseChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    triggerItem: resolutionTriggerItem,
  });
  queueSearchLibraryChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    sourceItem: (params as any)?.sourceItem,
  });
  queueChoosePileChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
  });
  queueChangeTargetChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
  });
  queueTapOrUntapChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueTapMatchingPermanentsChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    triggerItem: resolutionTriggerItem,
  });
  queueRepeatedZoneDraftChoicePromptFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueWarpWorldChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueCoinIgnoreOnePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  queueDieRollAgainPromptFromOracleIRResult(ctx, state, result, { controller, sourceName: String(irCtx.sourceName || '').trim() || 'Ability', sourceId: String(irCtx.sourceId || '').trim() || undefined, irCtx }); // B52
  queueChooseDieResultPromptFromOracleIRResult(ctx, state, result, { controller, sourceName: String(irCtx.sourceName || '').trim() || 'Ability', sourceId: String(irCtx.sourceId || '').trim() || undefined, irCtx, steps: adjustedSteps });
  queueSeparateIntoPilesPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  bridgeLibraryChaosExchangeFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    sourceItem: resolutionTriggerItem,
  });
  queueCopyPermanentChoicePromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
  });
  queueCopySpellStackPushFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
    sourceItem: params?.sourceItem ?? resolutionTriggerItem,
    oracleText: params?.oracleText,
  });
  // Generic action-like residual fallback runs last so specialized bridges claim their IR steps first.
  queueActionLikeResidualPromptsFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    irCtx,
  });
  };
  if (gameId && gameId !== 'unknown' && !(ctx as any).isReplaying) {
    ResolutionQueueManager.runWithDeferredStepAddedEvents(gameId, queueOracleIrResolutionPrompts);
  } else {
    queueOracleIrResolutionPrompts();
  }
  const resolutionQueueStepsAfter = gameId && gameId !== 'unknown' && !(ctx as any).isReplaying
    ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
    : resolutionQueueStepsBefore;
  persistUnqueuedPendingContinuationFromOracleIRResult(ctx, state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
    sourceId: String(irCtx.sourceId || '').trim() || undefined,
    resolutionQueueStepsBefore,
    resolutionQueueStepsAfter,
  });
  syncPreparedCopiesAfterBattlefieldControllerChanges(state, controllersBefore);
  syncPreparedCopiesFromControlChangeEffects(state);
  resyncPreparedExileCopiesWithControllers(state);
  syncIrTemporaryGrantEffectsToServerTemporaryAbilities(
    state,
    String(irCtx.sourceName || '').trim() || 'Ability',
  );
  syncIrPowerToughnessModifiersToTemporaryPTMods(
    state,
    String(irCtx.sourceName || '').trim() || 'Ability',
  );
  syncIrImpulseExileToPendingImpulseDraws(
    state,
    result,
    String(irCtx.sourceName || '').trim() || 'Ability',
  );
  syncIrAtNextEndStepTokenSacrificeFromOracleIRResult(state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
  });
  syncIrReanimationRidersFromOracleIRResult(state, result, {
    controller,
    sourceName: String(irCtx.sourceName || '').trim() || 'Ability',
  });
  syncIrPreparedStateFromOracleIRResult(state, result, irCtx);
  syncIrCopyTokenProvenanceFromOracleIRResult(state, result, irCtx);
  syncIrLinkedExilesFromOracleIRResult(ctx, state, result, irCtx);
  syncIrGraveyardExilesToSourcePermanentExiledCards(
    state,
    result,
    graveyardBefore,
    exileBefore,
    irCtx,
    params,
  );
  persistOracleIrApplyReplayDiffs(
    ctx,
    state,
    result,
    irCtx,
    params,
    countersBefore,
    permanentPatchesBefore,
    shieldsBefore,
    lifeBefore,
    playerCountersBefore,
    manaBefore,
    delayedTriggerIdsBefore,
  );
  return result;
}
