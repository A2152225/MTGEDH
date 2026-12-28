// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrServerCopyPermanentMoveZonePrompts.ts
// Origin parent: server/src/state/modules/oracleIrServerZoneSync.ts
// Cluster moved: queueCopyPermanentChoicePromptsFromOracleIRResult,
//   queueMoveZoneChoicePromptsFromOracleIRResult, and
//   queueMoveZoneDestinationChoicePromptsFromOracleIRResult, plus the
//   move-zone helpers they close over.
// Public entry symbols: queueCopyPermanentChoicePromptsFromOracleIRResult,
//   queueMoveZoneChoicePromptsFromOracleIRResult,
//   queueMoveZoneDestinationChoicePromptsFromOracleIRResult.
// Called from applyOracleIRStepsOnServer in the parent; not part of the public API.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { buildMoveZoneSelectionOptions } from '../../../../../rules-engine/src/oracleIRExecutorPlayerStepHandlers.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
  normalizeTopLibraryPromptCard,
} from '../oracleIrServerPromptResumeUtils.js';
import {
  applyCopyPermanentTriggerStep,
  copyPermanentTriggerStepNeedsTargetSelectionQueue,
  queueOptionalSelfCopyFromControlledCreature,
} from '../trigger-copy-permanent.js';
import {
  isBothPlayersMayPutPermanentFromHandStep,
  isControllerMayPutLandFromHandStep,
  isEachPlayerMayPutLandFromHandStep,
} from '../triggerLandPlayPromptUtils.js';
import { isHandCardToLibraryChoiceStep } from './oracleIrServerHandCardToLibraryPrompts.js';
import { isHandCardToExileChoiceStep } from './oracleIrServerHandCardToExilePrompts.js';

export function queueCopyPermanentChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  _state: any,
  result: OracleIRExecutionResult,
  params: {
    controller: PlayerID;
    sourceName?: string;
    sourceId?: string;
  },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourcePermanentId = String(params.sourceId || '').trim();
  if (!sourcePermanentId) return;

  const queuedKeys = new Set<string>();
  const candidates: OracleEffectStep[] = [];
  for (const step of result.skippedSteps || []) {
    if (step.kind === 'copy_permanent') candidates.push(step);
  }
  for (const step of result.pendingOptionalSteps || []) {
    if (step.kind === 'copy_permanent') candidates.push(step);
  }

  for (const step of candidates) {
    if (step.kind !== 'copy_permanent') continue;
    const copyStep = step as Extract<OracleEffectStep, { kind: 'copy_permanent' }>;
    if (!copyPermanentTriggerStepNeedsTargetSelectionQueue(copyStep)) continue;

    const queueKey = `copy_permanent:${String(copyStep.raw || '')}`;
    if (queuedKeys.has(queueKey)) continue;
    queuedKeys.add(queueKey);

    applyCopyPermanentTriggerStep(
      ctx,
      params.controller,
      sourceName,
      copyStep,
      {
        source: sourcePermanentId,
        permanentId: sourcePermanentId,
        sourceId: sourcePermanentId,
      },
    );
  }
  queueSelfCopyFromControlledCreatureChoicePromptsFromOracleIRResult(ctx, _state, result, params);
}

/**
 * "you may have it become a copy of another creature you control" (Deepfathom Echo): the executor
 * only records the temporary effect text, so the copy target is chosen here once the may was accepted.
 * Also called from the Effect Program bridge, which does not run applyOracleIRStepsOnServer.
 */
export function queueSelfCopyFromControlledCreatureChoicePromptsFromOracleIRResult(
  ctx: GameContext,
  _state: any,
  result: OracleIRExecutionResult,
  params: { controller: PlayerID; sourceName?: string; sourceId?: string },
): void {
  const gameId = String((ctx as any).gameId || '').trim();
  if (!gameId || gameId === 'unknown' || (ctx as any).isReplaying) return;
  const sourcePermanentId = String(params.sourceId || '').trim();
  if (!sourcePermanentId) return;
  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const queued = new Set<string>();
  for (const step of [...(result.appliedSteps || []), ...(result.skippedSteps || [])]) {
    if (step.kind !== 'grant_temporary_ability') continue;
    const stepText = [String((step as any).raw || ''), ...((step as any).effectText || [])].join(' ');
    if (!/become(?:s)? a copy of another creature you control/i.test(stepText)) continue;
    const queueKey = String((step as any).raw || '');
    if (queued.has(queueKey)) continue;
    queued.add(queueKey);
    queueOptionalSelfCopyFromControlledCreature(ctx, params.controller, sourceName, sourcePermanentId);
  }
}

function buildMoveZoneLibrarySearchPrompt(
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  built: NonNullable<ReturnType<typeof buildMoveZoneSelectionOptions>>,
  params: {
    controller: PlayerID;
    sourceName: string;
    sourceId?: string;
  },
): Record<string, unknown> {
  const availableCards = built.availableCards.map(normalizeTopLibraryPromptCard);
  const selectableIds = new Set(built.selectableCardIds);
  const nonSelectableCards = availableCards.filter(
    (card) => !selectableIds.has(String(card.id || '')),
  );

  return {
    type: ResolutionStepType.LIBRARY_SEARCH,
    playerId: built.playerId,
    description: `${params.sourceName}: ${String((step as any).raw || 'Choose cards')}`,
    mandatory: !built.optional,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    searchCriteria: String((step as any).raw || 'Choose cards to move'),
    minSelections: built.minSelections,
    maxSelections: built.maxSelections,
    destination: built.destination,
    reveal: false,
    shuffleAfter: built.shuffleAfter,
    remainderDestination: built.remainderDestination,
    remainderRandomOrder: built.remainderRandomOrder,
    remainderPlayerChoosesOrder: built.remainderPlayerChoosesOrder,
    availableCards,
    nonSelectableCards,
    selectableCardIds: [...selectableIds],
    filter: built.filter,
    searchZone: built.searchZone,
    persistLibrarySearchResolve: true,
    persistLibrarySearchResolveReason: 'stack_resolution',
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  };
}

// "from among them" picks after a reveal/look are looked-at library cards shown in the shared
// GRAVEYARD_SELECTION picker; only real graveyard (or milled-into-graveyard) pools are graveyard picks.
function moveZoneGraveyardSelectionZoneLabels(
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  built: NonNullable<ReturnType<typeof buildMoveZoneSelectionOptions>>,
  sourceName: string,
): { title: string; zoneLabel: string; emptyMessage: string } {
  const from = String((step as any).from || '').trim().toLowerCase();
  const combined = `${String((step.what as any)?.text || (step.what as any)?.raw || '')} ${String((step as any).raw || '')}`;
  const antecedent = String((step as any).thisWayAntecedentStepKind || '').trim().toLowerCase();
  const mentionsGraveyard = /\bgraveyards?\b/i.test(combined);
  const mentionsMill = /\bmill(?:ed|s)?\b/i.test(combined) || antecedent === 'mill';
  const zones = (built.availableCards || [])
    .map((card: any) => String(card?.zone || '').trim().toLowerCase())
    .filter(Boolean);
  const poolInGraveyard = zones.length > 0 && zones.every((zone) => zone === 'graveyard');
  const lookedAt = !mentionsGraveyard && !mentionsMill && !poolInGraveyard && from !== 'graveyard'
    && (from === 'library' || /\bfrom among (?:them|those|the revealed cards)\b|\brevealed\b|\blook(?:ed)? at\b/i.test(combined)
      || (zones.length > 0 && zones.every((zone) => zone === 'library')));
  if (lookedAt) {
    return {
      title: `${sourceName} — Select from looked-at cards`,
      zoneLabel: 'looked-at cards',
      emptyMessage: 'No valid cards among the looked-at cards.',
    };
  }
  return {
    title: `${sourceName} — Select from graveyard`,
    zoneLabel: 'graveyard',
    emptyMessage: 'No valid cards in graveyard.',
  };
}

/** GY-origin move_zone choices are graveyard picks, not library searches (Mirko / Emeria family). */
function buildMoveZoneGraveyardSelectionPrompt(
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  built: NonNullable<ReturnType<typeof buildMoveZoneSelectionOptions>>,
  params: {
    controller: PlayerID;
    sourceName: string;
    sourceId?: string;
  },
): Record<string, unknown> {
  const raw = String((step as any).raw || 'Choose cards from graveyard');
  const availableCards = built.availableCards.map(normalizeTopLibraryPromptCard);
  const selectableIds = new Set(built.selectableCardIds);
  const validTargets = availableCards
    .filter((card) => selectableIds.size === 0 || selectableIds.has(String(card.id || '')))
    .map((card) => ({
      id: String(card.id || ''),
      name: String(card.name || card.id || 'Card'),
      typeLine: String((card as any).type_line || (card as any).typeLine || ''),
      manaCost: String((card as any).mana_cost || (card as any).manaCost || ''),
      imageUrl: (card as any).imageUrl || (card as any).image_uris?.small || (card as any).image_uris?.normal,
      zoneOwnerId: String((card as any).zoneOwnerId || (card as any).owner || built.playerId || ''),
    }))
    .filter((card) => Boolean(card.id));

  const destination = built.destination === 'battlefield'
    ? 'battlefield'
    : built.destination === 'exile'
      ? 'exile'
      : 'hand';

  return {
    type: ResolutionStepType.GRAVEYARD_SELECTION,
    playerId: built.playerId,
    description: `${params.sourceName}: ${raw}`,
    mandatory: !built.optional,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    effectId: String(params.sourceId || params.sourceName || 'graveyard_move_zone'),
    cardName: params.sourceName,
    ...moveZoneGraveyardSelectionZoneLabels(step, built, params.sourceName),
    targetPlayerId: String(built.playerId || params.controller || ''),
    minTargets: built.minSelections,
    maxTargets: built.maxSelections,
    destination,
    validTargets,
    searchZone: 'graveyard',
    filter: built.filter,
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
  };
}

function collectMoveZoneChoiceSteps(
  result: OracleIRExecutionResult,
): Extract<OracleEffectStep, { kind: 'move_zone' }>[] {
  const steps: Extract<OracleEffectStep, { kind: 'move_zone' }>[] = [];
  const seen = new Set<string>();

  const isLandPlayFromHandStep = (
    step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ): boolean => isControllerMayPutLandFromHandStep(step)
    || isEachPlayerMayPutLandFromHandStep(step)
    || isBothPlayersMayPutPermanentFromHandStep(step);

  for (const gap of result.automationGaps || []) {
    if (String(gap.stepKind || '') !== 'move_zone') continue;
    if (!isOracleIrPlayerChoiceGap(gap)) {
      continue;
    }
    const destinationChoice = (gap.metadata as any)?.moveZoneDestinationChoice;
    if (Array.isArray(destinationChoice) && destinationChoice.length > 0) {
      // Handled by queueMoveZoneDestinationChoicePromptsFromOracleIRResult (OPTION_CHOICE).
      continue;
    }
    if (String((gap.metadata as any)?.warpWorldChoice || '').trim()) {
      continue;
    }
    const step = findSkippedOracleStep(result, gap) as Extract<OracleEffectStep, { kind: 'move_zone' }> | undefined;
    // Hand-to-library single-card moves use the dedicated OPTION_CHOICE bridge.
    if (!step || isLandPlayFromHandStep(step) || isHandCardToLibraryChoiceStep(step) || isHandCardToExileChoiceStep(step)) continue;
    const key = `${String((step as any).raw || '')}:${String((step.what as any)?.text || '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(step);
  }

  for (const step of result.skippedSteps || []) {
    if (step.kind !== 'move_zone') continue;
    const moveStep = step as Extract<OracleEffectStep, { kind: 'move_zone' }>;
    const matchingGaps = (result.automationGaps || []).filter((gap) => {
      if (String(gap.stepKind || '') !== 'move_zone') return false;
      return findSkippedOracleStep(result, gap) === moveStep
        || String(gap.raw || '') === String((moveStep as any).raw || '');
    });
    const isDestinationChoiceGap = matchingGaps.some((gap) => {
      const destinations = (gap.metadata as any)?.moveZoneDestinationChoice;
      return Array.isArray(destinations) && destinations.length > 0;
    });
    const isWarpWorldChoiceGap = matchingGaps.some((gap) =>
      Boolean(String((gap.metadata as any)?.warpWorldChoice || '').trim()),
    );
    if (isWarpWorldChoiceGap) continue;
    if (isDestinationChoiceGap) continue;
    // Unsupported / impossible skips must not re-queue the same LIBRARY_SEARCH
    // (Emeria upkeep reanimate looped when a non-creature pick failed to apply).
    if (!matchingGaps.some((gap) => isOracleIrPlayerChoiceGap(gap))) continue;
    if (isLandPlayFromHandStep(moveStep) || isHandCardToLibraryChoiceStep(moveStep) || isHandCardToExileChoiceStep(moveStep)) continue;
    const key = `${String((moveStep as any).raw || '')}:${String((moveStep.what as any)?.text || '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(moveStep);
  }

  return steps;
}

export function queueMoveZoneChoicePromptsFromOracleIRResult(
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

  const lookedCards = [
    ...((Array.isArray((result as any).lastLookedCards) ? (result as any).lastLookedCards : []) as any[]),
    ...((Array.isArray(result.lastMovedCards) ? result.lastMovedCards : []) as any[]),
    ...((Array.isArray(params.irCtx.lastLookedCards) ? params.irCtx.lastLookedCards : []) as any[]),
    ...((Array.isArray(params.irCtx.lastMovedCards) ? params.irCtx.lastMovedCards : []) as any[]),
  ];
  const selectionCtx = lookedCards.length > 0
    ? {
        ...params.irCtx,
        lastMovedCards: lookedCards,
        lastLookedCards: lookedCards,
      }
    : params.irCtx;

  for (const step of collectMoveZoneChoiceSteps(result)) {
    const built = buildMoveZoneSelectionOptions(state, step, selectionCtx);
    if (!built) continue;

    const queueKey = `move_zone:${String((step as any).raw || '')}:${String((step.what as any)?.text || '')}`;
    if (queuedKeys.has(queueKey)) continue;
    queuedKeys.add(queueKey);

    const promptBuilder = built.searchZone === 'graveyard'
      ? buildMoveZoneGraveyardSelectionPrompt
      : buildMoveZoneLibrarySearchPrompt;
    const lookedManifest = /^manifest one of those cards$/i.test(String((step as any).raw || '').trim())
      || /^one of those cards$/i.test(String((step.what as any)?.text || '').trim());
    const prompt = {
      ...promptBuilder(step, built, {
        controller: params.controller,
        sourceName,
        sourceId,
      }),
      ...(lookedManifest ? { remainderDestination: 'none', destinationFaceDown: true } : {}),
      ...(lookedCards.length > 0 ? { oracleIrLastMovedCardsJson: JSON.stringify(lookedCards) } : {}),
    };
    ResolutionQueueManager.addStep(
      gameId,
      attachOracleIrResumeMetadata(prompt, result, params) as any,
    );
  }
}

export function queueMoveZoneDestinationChoicePromptsFromOracleIRResult(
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
  const priorChosenObjectIds = [
    ...(Array.isArray(params.irCtx.selectorContext?.chosenObjectIds)
      ? params.irCtx.selectorContext!.chosenObjectIds
      : []),
    ...(Array.isArray((params.irCtx as any).chosenObjectIds)
      ? (params.irCtx as any).chosenObjectIds
      : []),
  ]
    .map((id) => String(id || '').trim())
    .filter(Boolean);

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    if (String(gap.stepKind || '') !== 'move_zone') continue;

    const destinations = (gap.metadata as any)?.moveZoneDestinationChoice;
    if (!Array.isArray(destinations) || destinations.length === 0) continue;

    const step = findSkippedOracleStep(result, gap) as Extract<OracleEffectStep, { kind: 'move_zone' }> | undefined;
    if (!step || step.kind !== 'move_zone') continue;

    const queueKey = `move_zone_destination:${String((step as any).raw || '')}:${destinations.join(',')}`;
    if (queuedKeys.has(queueKey)) continue;
    queuedKeys.add(queueKey);

    const graveyardReturn = /\bgraveyard\b/i.test(String((step as { raw?: string }).raw || ''));
    const libraryPlacementChoice = destinations.every((destination) => {
      const normalized = String(destination || '').trim();
      return normalized === 'top' || normalized === 'bottom';
    });
    const options = destinations.map((destination) => {
      const normalized = String(destination || '').trim();
      const battlefieldLabel = graveyardReturn ? 'To the battlefield' : 'Put onto the battlefield';
      const handLabel = graveyardReturn ? 'To your hand' : 'Put into your hand';
      const label = normalized === 'top'
        ? "Top of its owner's library"
        : normalized === 'bottom'
          ? "Bottom of its owner's library"
          : normalized === 'battlefield'
            ? battlefieldLabel
            : handLabel;
      return {
        id: normalized,
        label,
        description: normalized,
      };
    });
    const targetPermanentId = String(params.irCtx.targetPermanentId || '').trim();
    const targetSpellId = String(params.irCtx.targetSpellId || '').trim();

    ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
      type: ResolutionStepType.OPTION_CHOICE,
      playerId: params.controller,
      description: libraryPlacementChoice
        ? `${sourceName}: Put that card on the top or the bottom of its owner's library`
        : graveyardReturn
          ? `${sourceName}: Return it to the battlefield or to your hand`
          : `${sourceName}: Put the chosen cards onto the battlefield or into your hand`,
      mandatory: true,
      sourceId,
      sourceName,
      options,
      minSelections: 1,
      maxSelections: 1,
      oracleIrMoveZoneDestinationChoice: true,
      oracleIrChoiceStepJson: JSON.stringify([step]),
      oracleIrPriorChosenObjectIdsJson: JSON.stringify(Array.from(new Set(priorChosenObjectIds))),
      ...(targetPermanentId ? { oracleIrTargetPermanentId: targetPermanentId } : {}),
      ...(targetSpellId ? { oracleIrTargetSpellId: targetSpellId } : {}),
      ...((Array.isArray(result.lastMovedCards) && result.lastMovedCards.length > 0)
        || (Array.isArray(params.irCtx.lastMovedCards) && params.irCtx.lastMovedCards.length > 0)
        ? {
            oracleIrLastMovedCardsJson: JSON.stringify(
              (Array.isArray(result.lastMovedCards) && result.lastMovedCards.length > 0)
                ? result.lastMovedCards
                : params.irCtx.lastMovedCards,
            ),
          }
        : {}),
      oracleIrControllerId: params.controller,
      oracleIrSourceId: sourceId,
      oracleIrSourceName: sourceName,
    } as any, result, { ...params, controller: params.controller }) as any);
  }
}

