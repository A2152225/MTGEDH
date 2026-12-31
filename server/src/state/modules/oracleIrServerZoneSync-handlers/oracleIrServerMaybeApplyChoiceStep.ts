// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerMaybeApplyChoiceStep.ts
// Origin parent: oracleIrServerResumeAndChoiceApply.ts
// Cluster moved: maybeApplyOracleIrChoiceStepFromResolution.
// Public entry symbols: maybeApplyOracleIrChoiceStepFromResolution.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import {
  buildOracleIRExecutionContext,
  type OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolveBoundSelfOrSourceCreatureTargetId } from '../../../../../rules-engine/src/oracleIRExecutorBoundSelfCreatureTarget.js';
import type { GameContext } from '../../context.js';
import { scrySurveilResumeSelection } from '../oracleIrServerPromptResumeUtils.js';
import { applyDieRollAgainChoiceFromResolution } from './oracleIrServerDieRollAgainPrompts.js';
import { applyChooseDieResultChoiceFromResolution } from './oracleIrServerChooseDieResultPrompts.js';
import { applyKeeperChoiceFromResolution } from './oracleIrServerKeeperChoicePrompts.js';
import {
  poolKeyToManaSymbol,
  buildChosenManaFromDistribution,
} from './oracleIrServerManaCounterChoicePrompts.js';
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
import {
  extractOracleIrSelectionIds,
  resumeOracleIRStepWithChoiceFromResolution,
} from './oracleIrServerResumeAndChoiceApply.js';

function readOracleIrLastMovedCards(step: any): unknown[] | undefined {
  try {
    const parsed = JSON.parse(String(step?.oracleIrLastMovedCardsJson || '[]'));
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    return undefined;
  }
  return undefined;
}

export function maybeApplyOracleIrChoiceStepFromResolution(
  ctx: GameContext,
  step: any,
  response: {
    readonly selections?: unknown;
    readonly cancelled?: boolean;
    readonly splitAssignments?: { toBattlefield?: string[]; toHand?: string[] };
  },
): OracleIRExecutionResult | null {
  if (response.cancelled) {
    return null;
  }
  // Optional pay-life / pay-mana prompts carry oracleIrChoiceStepJson for resume,
  // but the selection is pay/decline ? not an object choice.
  if (step?.optionalPaymentPrompt === true) {
    return null;
  }
  // B52 Delina-style "you may roll again" yes/no.
  const dieRollAgain = applyDieRollAgainChoiceFromResolution(ctx, step, response, resumeOracleIRStepWithChoiceFromResolution);
  if (dieRollAgain !== undefined) return dieRollAgain;
  const chooseDieResult = applyChooseDieResultChoiceFromResolution(ctx, step, response, resumeOracleIRStepWithChoiceFromResolution);
  if (chooseDieResult !== undefined) return chooseDieResult;
  const keeperChoice = applyKeeperChoiceFromResolution(ctx, step, step?.oracleIrKeeperChoice ? extractOracleIrSelectionIds(response.selections) : [], resumeOracleIRStepWithChoiceFromResolution);
  if (keeperChoice !== undefined) return keeperChoice;

  const warpWorldChoice = String(step?.oracleIrWarpWorldChoice || '').trim();
  if (
    warpWorldChoice === WARP_WORLD_CHOICE_COMMANDER
    || warpWorldChoice === WARP_WORLD_CHOICE_AURA
    || warpWorldChoice === WARP_WORLD_CHOICE_REMAINDER
  ) {
    const choiceJson = String(step?.oracleIrChoiceStepJson || '').trim();
    if (!choiceJson) return null;
    let choiceSteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(choiceJson);
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      choiceSteps = parsed as OracleEffectStep[];
    } catch {
      return null;
    }
    const controller = String(step?.oracleIrControllerId || step?.playerId || '').trim() as PlayerID;
    if (!controller) return null;

    let selectorContext: Record<string, unknown> = {};
    if (warpWorldChoice === WARP_WORLD_CHOICE_COMMANDER) {
      const permanentId = String(step?.pendingCommanderPermanentId || '').trim();
      const choiceId = extractWarpWorldChoiceId(response.selections).toLowerCase();
      if (!permanentId || !choiceId) return null;
      const prior = parseJsonRecord(step?.oracleIrCommanderLibraryChoicesJson);
      prior[permanentId] = choiceId === 'library' || choiceId === 'stay' ? 'library' : 'command';
      selectorContext = { commanderLibraryChoices: prior };
    } else if (warpWorldChoice === WARP_WORLD_CHOICE_AURA) {
      const cardId = String(step?.pendingAuraCardId || '').trim();
      const attachId = extractWarpWorldChoiceId(response.selections);
      if (!cardId || !attachId) return null;
      const prior = parseJsonRecord(step?.oracleIrAuraAttachByCardIdJson);
      prior[cardId] = attachId;
      selectorContext = { auraAttachByCardId: prior };
    } else {
      const playerId = String(step?.pendingRemainderPlayerId || step?.playerId || '').trim();
      const bottomIds = extractBottomOrderIds(response.selections);
      if (!playerId || bottomIds.length === 0) return null;
      const prior = parseJsonArrayRecord(step?.oracleIrLibraryBottomOrderByPlayerJson);
      prior[playerId] = bottomIds;
      selectorContext = { libraryBottomOrderByPlayer: prior };
    }

    let lastMovedCards: unknown[] | undefined;
    try {
      const parsed = JSON.parse(String(step?.oracleIrLastMovedCardsJson || '[]'));
      if (Array.isArray(parsed) && parsed.length > 0) lastMovedCards = parsed;
    } catch {
      lastMovedCards = undefined;
    }
    let lastMovedCountByPlayer: Record<string, number> | undefined;
    try {
      const parsed = JSON.parse(String(step?.oracleIrLastMovedCountByPlayerJson || '{}'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const mapped: Record<string, number> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          const amount = Number(value);
          if (!key.trim() || !Number.isFinite(amount)) continue;
          mapped[key] = amount;
        }
        if (Object.keys(mapped).length > 0) lastMovedCountByPlayer = mapped;
      }
    } catch {
      lastMovedCountByPlayer = undefined;
    }

    return resumeOracleIRStepWithChoiceFromResolution(ctx, {
      controller,
      sourceId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
      sourceName: String(step?.oracleIrSourceName || step?.sourceName || '').trim() || undefined,
      steps: choiceSteps,
      selectorContext,
      ...(lastMovedCards ? { lastMovedCards } : {}),
      ...(lastMovedCountByPlayer ? { lastMovedCountByPlayer } : {}),
      ...(Number.isFinite(Number(step?.oracleIrXValue)) ? { xValue: Number(step.oracleIrXValue) } : {}),
    ...(Number.isFinite(Number(step?.oracleIrTimesKicked)) && Number(step?.oracleIrTimesKicked) > 0
      ? { wasKicked: true, timesKicked: Math.floor(Number(step.oracleIrTimesKicked)), kickerPaidCount: Math.floor(Number(step.oracleIrTimesKicked)) }
      : {}),
    });
  }

  if (step?.coinIgnoreOneChoice === true) {
    const choiceJson = String(step?.oracleIrChoiceStepJson || '').trim();
    if (!choiceJson) return null;
    let choiceSteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(choiceJson);
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      choiceSteps = parsed as OracleEffectStep[];
    } catch {
      return null;
    }
    const controller = String(step?.oracleIrControllerId || step?.playerId || '').trim() as PlayerID;
    if (!controller) return null;
    const keep = extractWarpWorldChoiceId(response.selections).toLowerCase();
    if (keep !== 'first' && keep !== 'second') return null;
    let priorKeeps: string[] = [];
    try {
      const parsed = JSON.parse(String(step?.coinIgnoreOneKeepChoicesJson || '[]'));
      if (Array.isArray(parsed)) priorKeeps = parsed.map((entry) => String(entry || '').trim()).filter(Boolean);
    } catch {
      priorKeeps = [];
    }
    priorKeeps.push(keep);
    let rawFlips: string[] = [];
    try {
      const parsed = JSON.parse(String(step?.coinIgnoreOneRawFlipsJson || '[]'));
      if (Array.isArray(parsed)) rawFlips = parsed.map((entry) => String(entry || '').trim()).filter(Boolean);
    } catch {
      rawFlips = [];
    }
    return resumeOracleIRStepWithChoiceFromResolution(ctx, {
      controller,
      sourceId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
      sourceName: String(step?.oracleIrSourceName || step?.sourceName || '').trim() || undefined,
      steps: choiceSteps,
      selectorContext: {
        coinIgnoreOneKeepChoices: priorKeeps,
        coinIgnoreOneRawFlips: rawFlips,
      },
    });
  }

  if (step?.oracleIrMoveZoneDestinationChoice === true) {
    const choiceJson = String(step?.oracleIrChoiceStepJson || '').trim();
    if (!choiceJson) return null;

    let choiceSteps: OracleEffectStep[] = [];
    try {
      const parsed = JSON.parse(choiceJson);
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      choiceSteps = parsed as OracleEffectStep[];
    } catch {
      return null;
    }

    const destination = extractOracleIrSelectionIds(response.selections)[0] || '';
    if (!destination) return null;

    let priorChosenObjectIds: string[] = [];
    try {
      const parsedPrior = JSON.parse(String(step?.oracleIrPriorChosenObjectIdsJson || '[]'));
      if (Array.isArray(parsedPrior)) {
        priorChosenObjectIds = parsedPrior.map((id) => String(id || '').trim()).filter(Boolean);
      }
    } catch {
      priorChosenObjectIds = [];
    }

    const controller = String(step?.oracleIrControllerId || step?.playerId || '').trim() as PlayerID;
    const xValue = Number(step?.oracleIrXValue);

    return resumeOracleIRStepWithChoiceFromResolution(ctx, {
      controller,
      sourceId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
      sourceName: String(step?.oracleIrSourceName || step?.sourceName || '').trim() || undefined,
      steps: choiceSteps,
      ...(priorChosenObjectIds.length > 0 ? { chosenObjectIds: priorChosenObjectIds } : {}),
      targetSpellId: String(step?.oracleIrTargetSpellId || '').trim() || undefined,
      selectorContext: {
        moveZoneDestination: destination,
        libraryPlacement: destination,
        ...(priorChosenObjectIds.length > 0 ? { chosenObjectIds: priorChosenObjectIds } : {}),
        ...(String(step?.oracleIrTargetPermanentId || '').trim()
          ? { targetPermanentId: String(step.oracleIrTargetPermanentId).trim() }
          : {}),
      },
      allowOptional: true,
      ...(Number.isFinite(xValue) ? { xValue } : {}),
      ...(readOracleIrLastMovedCards(step) ? { lastMovedCards: readOracleIrLastMovedCards(step) } : {}),
    });
  }

  const choiceJson = String(step?.oracleIrChoiceStepJson || '').trim();
  if (!choiceJson) {
    return null;
  }

  let choiceSteps: OracleEffectStep[] = [];
  try {
    const parsed = JSON.parse(choiceJson);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    choiceSteps = parsed as OracleEffectStep[];
  } catch {
    return null;
  }

  const firstStep = choiceSteps[0];
  const playerChoiceKind = String(step?.oracleIrPlayerChoiceKind || (firstStep as any)?.choice || '').trim();
  const selectionIds = extractOracleIrSelectionIds(response.selections);
  const controller = String(step?.oracleIrControllerId || step?.playerId || '').trim() as PlayerID;
  const probeCtx = buildOracleIRExecutionContext({
    controllerId: controller,
    sourceId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
    sourceName: String(step?.oracleIrSourceName || step?.sourceName || '').trim() || undefined,
    targetPermanentId: String(step?.oracleIrTargetPermanentId || '').trim() || undefined,
  });

  let chosenObjectIds: string[] | undefined;
  let selectorContext: Record<string, unknown> | undefined;
  let targetPermanentId: string | undefined = String(step?.oracleIrTargetPermanentId || '').trim() || undefined;

  if (firstStep?.kind === 'connive') {
    targetPermanentId = targetPermanentId
      || resolveBoundSelfOrSourceCreatureTargetId((ctx as any).state, (firstStep as any).target, probeCtx)
      || undefined;
  }

  if (firstStep?.kind === 'add_mana') {
    const selectionKind = String(step?.selectionKind || 'any_color');
    if (selectionKind === 'distribution') {
      const distribution = response.selections;
      if (!distribution || typeof distribution !== 'object' || Array.isArray(distribution)) {
        return null;
      }
      const chosenMana = buildChosenManaFromDistribution(distribution as Record<string, unknown>);
      if (!chosenMana) {
        return null;
      }
      selectorContext = { chosenMana };
    } else {
      const poolKey = typeof response.selections === 'string'
        ? response.selections
        : selectionIds[0];
      const chosenMana = poolKeyToManaSymbol(String(poolKey || ''));
      if (!chosenMana) {
        return null;
      }
      selectorContext = { chosenMana };
    }
  } else if (
    firstStep?.kind === 'add_counter'
    && (
      (firstStep as any).distribution === 'among'
      || /^distribute\b/i.test(String((firstStep as any).raw || ''))
    )
    && response.selections
    && typeof response.selections === 'object'
    && !Array.isArray(response.selections)
  ) {
    const distribution = response.selections;
    if (!distribution || typeof distribution !== 'object' || Array.isArray(distribution)) {
      return null;
    }
    const counterDistributionByTargetId: Record<string, number> = {};
    for (const [targetId, amountRaw] of Object.entries(distribution as Record<string, unknown>)) {
      const amount = Number(amountRaw ?? 0);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      counterDistributionByTargetId[String(targetId || '').trim()] = Math.floor(amount);
    }
    if (Object.keys(counterDistributionByTargetId).length === 0) {
      return null;
    }
    chosenObjectIds = Object.keys(counterDistributionByTargetId);
    selectorContext = { counterDistributionByTargetId, chosenObjectIds };
  } else if (firstStep?.kind === 'choose_pile' || playerChoiceKind === 'choose_pile') {
    const pileId = selectionIds[0] || '';
    if (!pileId) {
      return null;
    }
    selectorContext = { chosenPile: pileId, pileChoice: pileId };
  } else if (firstStep?.kind === 'change_target') {
    const phase = String(step?.oracleIrChangeTargetPhase || 'choose_spell').trim();
    if (phase === 'choose_new_target') {
      const chosenSpellId = String(step?.oracleIrTargetSpellId || '').trim();
      if (!chosenSpellId || selectionIds.length === 0) {
        return null;
      }
      chosenObjectIds = [chosenSpellId, ...selectionIds];
      selectorContext = { chosenSpellId, chosenObjectIds };
    } else if (selectionIds.length === 0) {
      return null;
    } else {
      chosenObjectIds = selectionIds;
      selectorContext = { chosenSpellId: selectionIds[0], chosenObjectIds: selectionIds };
    }
  } else if (firstStep?.kind === 'scry' || firstStep?.kind === 'surveil') {
    const resumed = scrySurveilResumeSelection(
      firstStep.kind,
      response.selections,
      (step as { oracleIrChosenObjectIds?: unknown }).oracleIrChosenObjectIds,
    );
    if (!resumed) return null;
    selectorContext = resumed.selectorContext;
    chosenObjectIds = resumed.chosenObjectIds;
  } else if (
    firstStep?.kind === 'connive'
    || firstStep?.kind === 'discard'
    || firstStep?.kind === 'sacrifice'
    || firstStep?.kind === 'search_library'
  ) {
    if (selectionIds.length === 0 && (firstStep as { optional?: boolean }).optional !== true) {
      return null;
    }
    const accumulatedChoiceIds = firstStep?.kind === 'sacrifice' && Array.isArray(step?.oracleIrAccumulatedChoiceIds)
      ? step.oracleIrAccumulatedChoiceIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    chosenObjectIds = accumulatedChoiceIds.length > 0
      ? Array.from(new Set([...accumulatedChoiceIds, ...selectionIds]))
      : selectionIds;
    const splitAssignments = (response as { splitAssignments?: { toBattlefield?: string[]; toHand?: string[] } }).splitAssignments;
    if (splitAssignments && typeof splitAssignments === 'object' && !Array.isArray(splitAssignments)) {
      selectorContext = { chosenObjectIds: selectionIds, splitAssignments };
    }
    if (firstStep?.kind === 'sacrifice' && (firstStep as { optional?: boolean }).optional === true && selectionIds.length === 0) {
      selectorContext = { ...(selectorContext || {}), chosenObjectIds: selectionIds, optionalSacrificeDeclined: true };
    }
  } else if (firstStep?.kind === 'move_zone') {
    const minSelections = Number(step?.minSelections);
    const allowsEmpty = Number.isFinite(minSelections) && minSelections <= 0;
    if (selectionIds.length === 0 && !allowsEmpty) {
      return null;
    }
    chosenObjectIds = selectionIds;
    const splitAssignments = (response as { splitAssignments?: { toBattlefield?: string[]; toHand?: string[] } }).splitAssignments;
    selectorContext = {
      chosenObjectIds: selectionIds,
      ...(splitAssignments && typeof splitAssignments === 'object' && !Array.isArray(splitAssignments)
        ? { splitAssignments }
        : {}),
    };
  } else if (
    firstStep?.kind === 'redistribute_life_totals'
    && response.selections
    && typeof response.selections === 'object'
    && !Array.isArray(response.selections)
  ) {
    const payload = response.selections as Record<string, unknown>;
    const lifeByPlayerIdRaw = payload.lifeByPlayerId ?? payload;
    if (!lifeByPlayerIdRaw || typeof lifeByPlayerIdRaw !== 'object' || Array.isArray(lifeByPlayerIdRaw)) {
      return null;
    }
    const lifeRedistributionByPlayerId: Record<string, number> = {};
    for (const [playerId, amountRaw] of Object.entries(lifeByPlayerIdRaw as Record<string, unknown>)) {
      const normalizedId = String(playerId || '').trim();
      if (!normalizedId) continue;
      const amount = Number(amountRaw ?? NaN);
      if (!Number.isFinite(amount)) continue;
      lifeRedistributionByPlayerId[normalizedId] = Math.max(0, Math.floor(amount));
    }
    selectorContext = { lifeRedistributionByPlayerId };
  } else if (step?.oracleIrChosenPlayerChoice === true) {
    // "Choose a player": the chosen player is "that player" (bound as targetPlayerId below).
    if (!selectionIds[0]) return null;
    selectorContext = { chosenPlayerId: String(selectionIds[0]).trim() };
    // maybeResumeOracleIRStepsAfterResolution reads oracleIrTargetPlayerId for the remaining steps.
    step.oracleIrTargetPlayerId = String(selectionIds[0]).trim();
  } else if (firstStep?.kind === 'player_choice' || playerChoiceKind) {
    const choiceId = selectionIds[0] || '';
    if (!choiceId) {
      return null;
    }
    if (playerChoiceKind === 'letter' || (firstStep as any)?.choice === 'letter') {
      selectorContext = { chosenLetter: choiceId.slice(0, 1) };
    } else if (playerChoiceKind === 'odd_even' || (firstStep as any)?.choice === 'odd_even') {
      const normalized = choiceId.toLowerCase();
      if (normalized !== 'odd' && normalized !== 'even') {
        return null;
      }
      selectorContext = { chosenOddEven: normalized };
    } else if (playerChoiceKind === 'chosen_card_type') {
      selectorContext = { chosenCardType: choiceId.toLowerCase() };
    } else if (playerChoiceKind === 'chosen_keyword') {
      selectorContext = { chosenKeyword: choiceId.toLowerCase() };
    } else if (playerChoiceKind === 'chosen_basic_land_type') {
      selectorContext = { chosenBasicLandType: choiceId.toLowerCase() };
    } else if (playerChoiceKind === 'card_type' || (firstStep as any)?.choice === 'card_type') {
      // "Choose a card type" (Vigean Intuition) is satisfied by selectorContext.chosenCardType.
      selectorContext = { chosenCardType: choiceId.toLowerCase() };
    } else if (playerChoiceKind === 'choose_permanents') {
      chosenObjectIds = selectionIds;
      selectorContext = { chosenObjectIds: selectionIds, choosePermanentsAnswered: true };
    } else if (selectionIds.length > 0) {
      chosenObjectIds = selectionIds;
      selectorContext = { chosenObjectIds: selectionIds };
    } else {
      chosenObjectIds = [choiceId];
      selectorContext = { chosenObjectIds: [choiceId] };
    }
  } else if (firstStep?.kind === 'choose_creature_type' || Boolean(step?.oracleIrChooseCreatureTypeResume)) {
    if (!selectionIds[0]) return null;
    selectorContext = { chosenCreatureType: selectionIds[0] };
  } else if (firstStep?.kind === 'look_choose_from_top' || firstStep?.kind === 'look_select_top') {
    const allowsEmptyLook = (firstStep as { optional?: boolean }).optional === true
      || Number(step?.minSelections) === 0
      || Number(step?.maxSelections) === 0;
    if (selectionIds.length === 0 && !allowsEmptyLook) {
      return null;
    }
    chosenObjectIds = selectionIds;
  } else if (firstStep?.kind === 'choose_card_name') {
    if (!selectionIds[0]) return null;
    selectorContext = { chosenCardName: selectionIds[0] };
  } else if (firstStep?.kind === 'targeted_player_action') {
    chosenObjectIds = selectionIds;
    selectorContext = {
      chosenObjectIds: selectionIds,
      ...(selectionIds[0]?.toLowerCase() === 'no' ? { targetedPlayerActionDeclined: true } : {}),
      ...(selectionIds[0]?.toLowerCase() === 'yes' ? { targetedPlayerActionAccepted: true } : {}),
      ...((firstStep as { action?: string }).action === 'guess_in_hand' && selectionIds[0]
        ? { targetedPlayerActionGuess: selectionIds[0].toLowerCase() }
        : {}),
    };
  } else if (firstStep?.kind === 'put_sticker') {
    if (selectionIds.length === 0) return null;
    chosenObjectIds = selectionIds;
    selectorContext = { chosenObjectIds: selectionIds, targetPermanentId: selectionIds[0] };
  } else if (selectionIds.length > 0 || ((firstStep as { optional?: boolean })?.optional === true && String(firstStep?.kind || '') === 'move_zone')) {
    chosenObjectIds = selectionIds;
  } else {
    return null;
  }

  const stepResumeSelectorContext =
    step?.oracleIrResumeSelectorContext && typeof step.oracleIrResumeSelectorContext === 'object'
      ? (step.oracleIrResumeSelectorContext as Record<string, unknown>)
      : undefined;
  if (stepResumeSelectorContext && Array.isArray(chosenObjectIds)) {
    step.oracleIrResumeSelectorContext = { ...stepResumeSelectorContext, chosenObjectIds };
  }
  const selectedStackSpellId =
    Array.isArray(step?.targetTypes) && step.targetTypes.includes('stack') && selectionIds[0]
      ? String(selectionIds[0]).trim()
      : String(step?.oracleIrTargetSpellId || '').trim();
  const resolvedTargetPermanentId =
    targetPermanentId
    || (!selectedStackSpellId && Array.isArray(step?.targetTypes) && (step.targetTypes.includes('creature') || step.targetTypes.includes('permanent')) && selectionIds[0]
      ? String(selectionIds[0]).trim()
      : undefined);
  const mergedSelectorContext = {
    ...(stepResumeSelectorContext || {}),
    ...(selectorContext || {}),
    ...(resolvedTargetPermanentId ? { targetPermanentId: resolvedTargetPermanentId } : {}),
    ...(selectedStackSpellId ? { targetSpellId: selectedStackSpellId } : {}),
  };

  return resumeOracleIRStepWithChoiceFromResolution(ctx, {
    ...(selectedStackSpellId ? { targetSpellId: selectedStackSpellId } : {}),
    controller,
    answeringPlayerId: String(step?.playerId || '').trim() || undefined,
    sourceId: String(step?.oracleIrSourceId || step?.sourceId || '').trim() || undefined,
    sourceName: String(step?.oracleIrSourceName || step?.sourceName || '').trim() || undefined,
    steps: choiceSteps,
    ...(step?.oracleIrChosenPlayerChoice === true && selectionIds[0]
      ? { targetPlayerId: String(selectionIds[0]).trim() as PlayerID }
      : String(step?.oracleIrTargetPlayerId || '').trim()
        ? { targetPlayerId: String(step.oracleIrTargetPlayerId).trim() as PlayerID }
        : {}),
    ...(chosenObjectIds ? { chosenObjectIds } : {}),
    ...(Object.keys(mergedSelectorContext).length > 0 ? { selectorContext: mergedSelectorContext } : {}),
    ...(Number.isFinite(Number(step?.oracleIrXValue)) ? { xValue: Number(step.oracleIrXValue) } : {}),
    ...(Number.isFinite(Number(step?.oracleIrReferenceAmount))
      ? { referenceAmount: Math.max(0, Math.floor(Number(step.oracleIrReferenceAmount))) }
      : {}),
    allowOptional:
      (firstStep as { optional?: boolean })?.optional === true
      || /^you may\b/i.test(String((firstStep as any)?.raw || '')),
    ...(readOracleIrLastMovedCards(step) ? { lastMovedCards: readOracleIrLastMovedCards(step) } : {}),
    ...(() => {
      try {
        const parsed = JSON.parse(String(step?.oracleIrLastSacrificedPermanentsJson || '[]'));
        return Array.isArray(parsed) && parsed.length > 0 ? { lastSacrificedPermanents: parsed } : {};
      } catch {
        return {};
      }
    })(),
  });
}


