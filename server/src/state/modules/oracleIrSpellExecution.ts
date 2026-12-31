import type { PlayerID } from '../../../../shared/src/index.js';
import { bindSnowManaSpentSteps } from './oracleIrSnowManaSpent.js';
import { prepareConditionalSpellDamage } from '../../../../rules-engine/src/oracleIRExecutorConditionalSpellDamage.js';
import { prepareLinkedGroupSpellFollowUps } from '../../../../rules-engine/src/oracleIRLinkedGroupSpellFollowUps.js';
import { bindDividedSpellPrevention, prepareConditionalSpellFollowUps } from '../../../../rules-engine/src/oracleIRExecutorConditionalSpellFollowUps.js';
import { prepareKickedGraveyardExileReplacement } from '../../../../rules-engine/src/oracleIRKickedGraveyardExileReplacement.js';
import { isLegacySpellRoutedToOracleIr } from './oracleIrLegacySpellIrRoute.js';
import { castAlternateCostContextFromStackItem } from './oracleIrCastAlternateCostContext.js';
import { enrichOracleIrTargetBindingWithStackTarget } from './triggeredAbilityStackTargets.js';
import { effectiveCleaveSpellOracleText } from '../../../../rules-engine/src/oracleIRParserCleaveOracleText.js';
import type { OracleEffectStep } from '../../../../rules-engine/src/oracleIR.js';
import {
  inferOracleIrTargetBinding,
  oracleIrTargetBindingToBaseContext,
  oracleIrTargetBindingToEventHint,
} from '../../../../rules-engine/src/oracleIrTargetBinding.js';
import {
  applyOracleIRStepsToGameState,
  buildOracleIRExecutionContext,
  type OracleIRExecutionResult,
} from '../../../../rules-engine/src/oracleIRExecutor.js';
import {
  describeOracleIrExecutionHandledIncomplete,
  hasUnqueuedPlayerChoiceGap,
  isOracleIrMandatoryExecutionComplete,
  logOracleIrAllOrNothingFailure,
} from './oracleIrStepWiring.js';
import { isOracleIrContinuationBridged } from './oracleIrContinuationBridge.js';
import type { GameContext } from '../context.js';
import { ResolutionQueueManager } from '../resolution/index.js';
import {
  applyMillReplacementEffectsToSteps,
  applyOracleIRStepsOnServer,
  buildShadowProbeContext,
  hydrateOracleIRPlayerZonesFromContext,
} from './oracleIrServerZoneSync.js';
import { cancelStaleTriggerOrderStepsAfterStackExile } from './stackExileResolutionCleanup.js';
import {
  probeOracleEffectProgramShadow,
  requiresSpellEffectProgramOrchestration,
  startOracleEffectProgramOnServer,
} from './oracleIrEffectProgramServer.js';
import {
  collectSpellResolutionEffectSteps,
  type CollectOracleEffectStepsOptions,
} from './trigger-runtime-wiring.js';
import { extractOracleCardLookupKeys } from './oracleIrCompiledOverlayLookup.js';
import { debug, debugWarn } from '../../utils/debug.js';
import { normalizeOracleIrSelectedModeIds } from './oracleIrModeSelection.js';
import { isOracleIrSpellPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { parseRatherThanPayThisSpellManaCost } from './alternate-costs.js';
import { isSpellEffectOwnedByOracleIrPrimary } from './oracleIrSpellLegacyRouting.js';
import { stackInputContext } from './oracleIrStackAnnouncement.js';
import { applyInstantSorceryGraveyardConditionalTokenRider } from './stackResolveSpellPostCategorizeRidersUtils.js';
import { withCurrentPowerToughnessHook } from './currentPowerToughness.js';
import { normalizeDamageDivisionMap } from './dividedDamageDivision.js';

export { isOracleIrSpellPrimaryEnabled } from './oracleIrFeatureFlags.js';
import { oracleIrOutcomeAlreadyAppliedByReplayMutations } from './replayAppliedOracleIrMutationDedup.js';
import { tryRouteDedicatedPromptSpellBeforeEffectProgram } from './dedicatedPromptEffectProgramRouting.js';

export interface TryResolveSpellViaOracleIRParams {
  readonly controller: PlayerID;
  readonly spellName: string;
  readonly oracleText: string;
  readonly sourceId?: string;
  readonly sourcePermanentId?: string;
  readonly targets?: readonly string[];
  readonly xValue?: number;
  readonly damageDivisionByTargetId?: Readonly<Record<string, number>>;
  readonly selectedModeIds?: readonly string[];
  readonly castFromGraveyard?: boolean;
  readonly giftPromised?: boolean;
  readonly teamworkWasPaid?: boolean;
  readonly chosenColor?: string;
  readonly chosenCreatureType?: string;
  readonly sourceColors?: readonly string[];
  readonly sourceImage?: string;
  readonly sourceItem?: any;
  readonly card?: any;
  readonly effectiveCard?: any;
  readonly cardId?: string;
}

export interface TryResolveSpellViaOracleIRResult {
  readonly handled: boolean;
  readonly applied: number;
  readonly shadowWouldHandle: boolean;
  readonly legacySpellSpecOp?: string;
}

function collectSpellSteps(
  oracleText: string,
  sourceName: string,
  options?: CollectOracleEffectStepsOptions,
): OracleEffectStep[] {
  return collectSpellResolutionEffectSteps(oracleText, sourceName, options);
}

/** Map COLOR_CHOICE words / letters to EP/executor `chosenMana` symbols. */
function chosenColorToChosenMana(raw: string | undefined): string | undefined {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  if (/^\{[WUBRG]\}$/i.test(trimmed)) return trimmed.toUpperCase();
  if (/^[WUBRG]$/i.test(trimmed)) return `{${trimmed.toUpperCase()}}`;
  const colorNameToSymbol: Record<string, string> = {
    white: '{W}',
    blue: '{U}',
    black: '{B}',
    red: '{R}',
    green: '{G}',
  };
  return colorNameToSymbol[trimmed.toLowerCase()] || undefined;
}

function readSourceGrantedAbilities(sourceItem: any): string[] | undefined {
  const raw = sourceItem?.grantedAbilities;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const names = raw
    .map((value: unknown) => (
      typeof value === 'string'
        ? value.trim()
        : String((value as any)?.name || (value as any)?.type || '').trim()
    ))
    .filter(Boolean);
  return names.length > 0 ? names : undefined;
}

function exiledCostCardsContext(params: TryResolveSpellViaOracleIRParams): { lastExiledCards?: readonly any[] } {
  const card = params.effectiveCard || params.card || (params.sourceItem as any)?.card;
  const raw = (params.sourceItem as any)?.exiledCostCards ?? (card as any)?.exiledCostCards;
  return Array.isArray(raw) && raw.length > 0 ? { lastExiledCards: raw } : {};
}

function readRevealedCostCards(params: TryResolveSpellViaOracleIRParams): { lastRevealedCards?: readonly any[] } {
  const card = params.effectiveCard || params.card || (params.sourceItem as any)?.card;
  const raw = (params.sourceItem as any)?.revealedCostCards ?? (card as any)?.revealedCostCards;
  return Array.isArray(raw) && raw.length > 0 ? { lastRevealedCards: raw } : {};
}

function ratherThanPayCostContext(params: TryResolveSpellViaOracleIRParams): {
  alternateCostPaid?: boolean;
  paidAlternateCostRaw?: string;
} {
  const card = params.effectiveCard || params.card || (params.sourceItem as any)?.card;
  const oracle = String(params.oracleText || card?.oracle_text || (card as any)?.oracleText || '');
  const ratherThan = parseRatherThanPayThisSpellManaCost(oracle);
  if (!ratherThan) return {};
  const altId = String(
    (params.sourceItem as any)?.alternateCostId || (card as any)?.alternateCostId || '',
  ).trim().toLowerCase();
  if (altId === 'alternate') {
    return { alternateCostPaid: true, paidAlternateCostRaw: ratherThan };
  }
  return { alternateCostPaid: false };
}

function buildSpellIrContext(
  state: any,
  params: TryResolveSpellViaOracleIRParams,
  targetBinding: ReturnType<typeof inferOracleIrTargetBinding>,
) {
  const chosenMana = chosenColorToChosenMana(params.chosenColor);
  const stackInputs = stackInputContext(state, params.sourceItem, {
    xValue: params.xValue, card: params.effectiveCard ?? params.card, targets: params.targets,
  });
  const dieRollResultsRaw = (params.sourceItem as any)?.dieRollResults ?? (params.sourceItem as any)?.card?.dieRollResults;
  const dieRollResults = Array.isArray(dieRollResultsRaw)
    ? dieRollResultsRaw.map(Number).filter((value: number) => Number.isFinite(value))
    : [];
  const sourceGrantedAbilities = readSourceGrantedAbilities(params.sourceItem);
  const damageDivisionByTargetId = normalizeDamageDivisionMap(
    params.damageDivisionByTargetId
    ?? (params.sourceItem as any)?.damageDivisionByTargetId
    ?? (params.card as any)?.damageDivisionByTargetId
    ?? (params.effectiveCard as any)?.damageDivisionByTargetId,
  );
  return buildOracleIRExecutionContext(
    {
      controllerId: params.controller,
      sourceId: params.sourceId || params.sourcePermanentId,
      sourceName: params.spellName,
      sourceObjectType: 'spell',
      ...stackInputs,
      ...(damageDivisionByTargetId ? { damageDivisionByTargetId } : {}),
      ...(dieRollResults.length > 0 ? { dieRollResults } : {}),
      ...(sourceGrantedAbilities ? { sourceGrantedAbilities } : {}),
      sourceColors: params.sourceColors,
      ...(typeof params.giftPromised === 'boolean' ? { giftPromised: params.giftPromised } : {}),
      ...(typeof params.teamworkWasPaid === 'boolean' ? { teamworkWasPaid: params.teamworkWasPaid } : {}),
      ...(() => {
        const tk = Number((params.sourceItem as any)?.timesKicked ?? (params.sourceItem as any)?.kickerPaidCount ?? (params.card as any)?.timesKicked ?? (params.effectiveCard as any)?.timesKicked ?? 0);
        const wk = (params.sourceItem as any)?.wasKicked === true || (params.card as any)?.wasKicked === true || (params.effectiveCard as any)?.wasKicked === true || (Number.isFinite(tk) && tk > 0);
        return wk ? { wasKicked: true, ...(Number.isFinite(tk) && tk > 0 ? { timesKicked: Math.floor(tk), kickerPaidCount: Math.floor(tk) } : {}) } : {};
      })(),
      ...(typeof (params.sourceItem as any)?.wasBargained === 'boolean'
        ? { wasBargained: (params.sourceItem as any).wasBargained as boolean }
        : {}),
      ...ratherThanPayCostContext(params),
      ...castAlternateCostContextFromStackItem(params.sourceItem, params.effectiveCard || params.card),
      ...(params.castFromGraveyard ? { castFromZone: 'graveyard' } : {}),
      ...exiledCostCardsContext(params),
      ...oracleIrTargetBindingToBaseContext(targetBinding),
      ...readRevealedCostCards(params),
      selectorContext: {
        ...oracleIrTargetBindingToBaseContext(targetBinding).selectorContext,
        ...(params.chosenColor ? { chosenColor: params.chosenColor } : {}),
        ...(chosenMana ? { chosenMana } : {}),
        ...(params.chosenCreatureType ? { chosenCreatureType: params.chosenCreatureType } : {}),
      },
    },
    {
      ...oracleIrTargetBindingToEventHint(targetBinding),
      sourceObjectType: 'spell',
      sourceColors: params.sourceColors,
      castFromZone: params.castFromGraveyard ? 'graveyard' : undefined,
      chosenColor: params.chosenColor,
      chosenCreatureType: params.chosenCreatureType,
    },
  );
}

export function isOracleIrExecutionHandled(
  result: OracleIRExecutionResult,
  resolutionQueueStepsBefore: number,
  resolutionQueueStepsAfter: number,
  parsedSteps?: readonly OracleEffectStep[],
  state?: any,
  gameId?: string,
): boolean {
  const queueGrew = resolutionQueueStepsAfter > resolutionQueueStepsBefore;
  const continuationBridged = isOracleIrContinuationBridged({ state, gameId, resolutionQueueStepsBefore, resolutionQueueStepsAfter });
  if (hasUnqueuedPlayerChoiceGap(result, continuationBridged, state)) return false;

  const pendingContinuation = (result.pendingContinuationSteps || []).length;
  if (pendingContinuation > 0 && !continuationBridged) return false;

  const applied = result.appliedSteps.length;
  const pendingOptional = (result.pendingOptionalSteps || []).length;
  const hasEffect =
    applied > 0
    || pendingOptional > 0
    || pendingContinuation > 0
    || queueGrew
    || continuationBridged
    || (result.automationGaps || []).some((gap) => gap.classification === 'player_choice');

  if (!hasEffect) return false;

  if (parsedSteps && parsedSteps.length > 0) {
    return isOracleIrMandatoryExecutionComplete(parsedSteps, result, {
      resolutionQueueStepsBefore,
      resolutionQueueStepsAfter,
      state,
      gameId,
    });
  }

  return true;
}

function probeOracleIrSpellShadow(
  ctx: GameContext,
  params: TryResolveSpellViaOracleIRParams,
  steps: readonly OracleEffectStep[],
): OracleIRExecutionResult | null {
  if (steps.length === 0) return null;

  const normalizedSelectedModeIds = normalizeOracleIrSelectedModeIds(steps, params.selectedModeIds);

  try {
    const shadowCtx = buildShadowProbeContext(ctx);
    const state = structuredClone((shadowCtx as any).state);
    hydrateOracleIRPlayerZonesFromContext(shadowCtx, state);
    const targetBinding = enrichOracleIrTargetBindingWithStackTarget(state, params.targets, inferOracleIrTargetBinding(state, params.targets || [], params.controller));
    const irCtx = buildSpellIrContext(state, params, targetBinding);
    const adjustedSteps = applyMillReplacementEffectsToSteps(
      shadowCtx,
      [...steps],
      params.controller,
      targetBinding.targetPlayerId,
      state,
      irCtx,
    );

    return applyOracleIRStepsToGameState(state, adjustedSteps, withCurrentPowerToughnessHook({
      ...irCtx,
      interactivePlayerChoices: true,
    }), {
      allowOptional: true,
      selectedModeIds: normalizedSelectedModeIds,
      haltOnPlayerChoiceRequired: true,
    });
  } catch (err) {
    debugWarn(1, `[oracleIR-shadow] Probe failed for ${params.spellName}:`, err);
    return null;
  }
}

function applyOracleIrSpellStructuralSupplements(
  ctx: GameContext,
  params: TryResolveSpellViaOracleIRParams,
): void {
  const oracleTextLower = String(params.oracleText || '').toLowerCase();
  const supplementItem = params.sourceItem || {
    castFromGraveyard: params.castFromGraveyard,
    card: {
      castFromGraveyard: params.castFromGraveyard,
      castWithAbility: params.castFromGraveyard ? 'flashback' : undefined,
    },
  };
  const supplementTargets = (Array.isArray(params.targets) && params.targets.length > 0
    ? params.targets
    : Array.isArray(supplementItem?.targets)
      ? supplementItem.targets
          .map((targetRef: any) => (typeof targetRef === 'string' ? targetRef : String(targetRef?.id || '')))
          .filter(Boolean)
      : []) as string[];

  applyInstantSorceryGraveyardConditionalTokenRider(ctx, {
    controller: params.controller,
    card: params.sourceItem?.card || { id: params.sourceId, name: params.spellName },
    effectiveCard: { name: params.spellName },
    item: supplementItem,
    oracleText: params.oracleText,
    oracleTextLower,
    targets: supplementTargets,
    spellXValue: params.xValue,
    uncategorizedSpellFallbackApplied: 0,
  });
}

export function tryResolveSpellViaOracleIR(
  ctx: GameContext,
  params: TryResolveSpellViaOracleIRParams,
): TryResolveSpellViaOracleIRResult {
  const cardKeys = extractOracleCardLookupKeys({
    cardId: params.cardId,
    cardName: params.spellName,
    sourceName: params.spellName,
    card: params.card,
    effectiveCard: params.effectiveCard,
    sourceItem: params.sourceItem,
  });
  const cleaveOracleText = effectiveCleaveSpellOracleText(
    params.oracleText,
    String((params.sourceItem as any)?.alternateCostId || (params.card as any)?.alternateCostId || '').trim(),
  );
  const selectedTargets = params.targets?.length ? params.targets : (params.sourceItem as any)?.targets;
  const steps = prepareLinkedGroupSpellFollowUps(prepareKickedGraveyardExileReplacement(bindDividedSpellPrevention(prepareConditionalSpellFollowUps(prepareConditionalSpellDamage(
    bindSnowManaSpentSteps(collectSpellSteps(cleaveOracleText, params.spellName, cardKeys), params.sourceItem, params.card),
    params.targets?.length ? params.targets : (params.sourceItem as any)?.targets,
  )), selectedTargets), selectedTargets,
  (params.sourceItem as any)?.wasKicked === true || (params.card as any)?.wasKicked === true
    || (params.effectiveCard as any)?.wasKicked === true
    || Number((params.sourceItem as any)?.timesKicked ?? (params.sourceItem as any)?.kickerPaidCount
      ?? (params.card as any)?.timesKicked ?? (params.effectiveCard as any)?.timesKicked ?? 0) > 0));
  if (steps.length === 0) {
    return { handled: false, applied: 0, shadowWouldHandle: false };
  }

  const normalizedSelectedModeIds = normalizeOracleIrSelectedModeIds(steps, params.selectedModeIds);
  const routedFromLegacy = isLegacySpellRoutedToOracleIr(cleaveOracleText, params.spellName);
  const primary = isOracleIrSpellPrimaryEnabled() || routedFromLegacy;
  const state = (ctx as any).state;
  const targetBinding = enrichOracleIrTargetBindingWithStackTarget(state, params.targets, inferOracleIrTargetBinding(state, params.targets || [], params.controller));
  const irCtx = buildSpellIrContext(state, params, targetBinding);
  const executionOptions = {
    allowOptional: true,
    selectedModeIds: normalizedSelectedModeIds,
  };

  // Recorded IR outcome mutations of this stack item were already applied (replay driver
  // re-applying mutation events before a live resolveTopOfStack): do not run the spell again.
  if (
    primary
    && !(ctx as any).isReplaying
    && oracleIrOutcomeAlreadyAppliedByReplayMutations(ctx, params.sourceId)
  ) {
    debug(2, '[oracleIR] ' + params.spellName + ': outcome already applied by replayed IR mutation events; skipping re-resolution');
    return { handled: true, applied: 0, shadowWouldHandle: false };
  }

  // Lim-Dul's Vault / Dance with Calamity resolve through their dedicated prompts; the Effect
  // Program would otherwise queue a generic Yes/No for their repeatable "you may" clause.
  if (
    primary
    && !(ctx as any).isReplaying
    && tryRouteDedicatedPromptSpellBeforeEffectProgram(ctx, {
      controller: params.controller,
      spellName: params.spellName,
      oracleText: params.oracleText,
      effectiveCard: params.effectiveCard,
      card: params.card,
      sourceImage: params.sourceImage,
      sourceItem: params.sourceItem,
    })
  ) {
    return { handled: true, applied: 0, shadowWouldHandle: false };
  }

  const useEffectProgram = requiresSpellEffectProgramOrchestration(steps, normalizedSelectedModeIds);
  const effectProgramParams = {
    controller: params.controller,
    sourceName: params.spellName,
    sourceId: params.sourceId,
    sourceImage: params.sourceImage,
    steps,
    irCtx,
    executionOptions,
    programIdPrefix: `spell:${params.sourceId || params.spellName}`,
    sourceCardId: String(
      params.card?.id || params.sourceItem?.card?.id || params.effectiveCard?.id || '',
    ).trim() || undefined,
    metadata: { family: 'spell_resolution' },
  };

  if (!primary) {
    const shadowResult = useEffectProgram
      ? null
      : probeOracleIrSpellShadow(ctx, params, steps);
    const directShadowWouldHandle = shadowResult
      ? isOracleIrExecutionHandled(shadowResult, 0, 0)
      : false;
    const effectProgramShadowWouldHandle = useEffectProgram
      ? probeOracleEffectProgramShadow(ctx, effectProgramParams)
      : false;
    const shadowWouldHandle = directShadowWouldHandle || effectProgramShadowWouldHandle;

    if (shadowWouldHandle) {
      debug(
        2,
        `[oracleIR-shadow] ${params.spellName}: ${useEffectProgram ? 'Effect Program' : 'direct IR'} would handle` +
          (directShadowWouldHandle
            ? ` (${shadowResult?.appliedSteps.length ?? 0} applied, ${shadowResult?.pendingContinuationSteps?.length ?? 0} continuation)`
            : ''),
      );
    }

    return {
      handled: false,
      applied: 0,
      shadowWouldHandle,
    };
  }

  if (useEffectProgram) {
    if (
      (ctx as any).isReplaying
      && (routedFromLegacy || isSpellEffectOwnedByOracleIrPrimary(params.oracleText, params.spellName))
    ) {
      return { handled: true, applied: 0, shadowWouldHandle: false };
    }
    const effectProgramResult = startOracleEffectProgramOnServer(ctx, effectProgramParams);
    if (effectProgramResult.handled) {
      if (effectProgramResult.waitingForChoice && !effectProgramResult.completed) {
        applyOracleIrSpellStructuralSupplements(ctx, params);
        // Choice is queued on the resolution queue — do not fall through to legacy handlers.
        return { handled: true, applied: 0, shadowWouldHandle: false };
      }
      applyOracleIrSpellStructuralSupplements(ctx, params);
      cancelStaleTriggerOrderStepsAfterStackExile(ctx);
      return {
        handled: true,
        applied: effectProgramResult.completed ? 1 : 0,
        shadowWouldHandle: false,
      };
    }
  }

  if (
    (ctx as any).isReplaying
    && (routedFromLegacy || isSpellEffectOwnedByOracleIrPrimary(params.oracleText, params.spellName))
  ) {
    return { handled: true, applied: 0, shadowWouldHandle: false };
  }

  try {
    const gameId = String((ctx as any).gameId || 'unknown');
    const queueBefore = gameId !== 'unknown'
      ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
      : 0;

    const result = applyOracleIRStepsOnServer(
      ctx,
      state,
      steps,
      irCtx,
      executionOptions,
      {
        controller: params.controller,
        targetPlayerId: targetBinding.targetPlayerId,
        applyMillReplacements: true,
        sourceItem: params.sourceItem,
        oracleText: params.oracleText,
      },
    );

    const queueAfter = gameId !== 'unknown'
      ? (ResolutionQueueManager.getQueue(gameId).steps?.length ?? 0)
      : queueBefore;
    const handled = isOracleIrExecutionHandled(result, queueBefore, queueAfter, steps, state, gameId);
    const applied = result.appliedSteps.length;

    applyOracleIrSpellStructuralSupplements(ctx, params);
    cancelStaleTriggerOrderStepsAfterStackExile(ctx);

    if (handled) {
      debug(
        2,
        `[oracleIR] Primary spell resolution for ${params.spellName}: ${applied} step(s) applied` +
          ((result.pendingContinuationSteps?.length ?? 0) > 0
            ? `, ${result.pendingContinuationSteps!.length} pending continuation`
            : '') +
          ((result.pendingOptionalSteps?.length ?? 0) > 0
            ? `, ${result.pendingOptionalSteps!.length} optional pending`
            : ''),
      );
    } else {
      logOracleIrAllOrNothingFailure(
        'spell',
        params.spellName,
        describeOracleIrExecutionHandledIncomplete(result, queueBefore, queueAfter, steps, state, gameId),
        { applied, parsed: steps.length },
        {
          gameId: gameId !== 'unknown' ? gameId : undefined,
          effectText: params.oracleText,
        },
      );
    }

    return { handled, applied, shadowWouldHandle: false };
  } catch (err) {
    debugWarn(1, `[oracleIR] Primary spell resolution failed for ${params.spellName}:`, err);
    applyOracleIrSpellStructuralSupplements(ctx, params);
    return { handled: false, applied: 0, shadowWouldHandle: false };
  }
}
