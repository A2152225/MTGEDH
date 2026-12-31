/**
 * Origin parent: oracleIrServerChoiceFamilyPrompts.ts
 * Cluster: queue prompts for action-like residual rewrites
 *   (each-player may-put-from-hand, each-opponent may-sacrifice,
 *   opponent creature-type / among-them choices).
 * Public: queueActionLikeResidualPromptsFromOracleIRResult
 * Leaf must not import oracleIrServerZoneSync.ts or the handlers index.
 */

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type {
  OracleIRExecutionContext,
  OracleIRExecutionResult,
} from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolvePlayers } from '../../../../../rules-engine/src/oracleIRExecutorPlayerResolvePlayers.js';
import {
  isEachPlayerMayPutFromHandOracleStep,
  isEachPlayerMayPutLandFromHandOracleStep,
} from '../../../../../rules-engine/src/oracleIRPerPlayerOptional.js';
import { cardMatchesEachPlayerPutFromHand } from '../../../../../rules-engine/src/oracleIRExecutorMoveZoneGuardsEachPlayerPutFromHand.js';
import { buildSacrificeTargetSelectionOptions } from '../../../../../rules-engine/src/oracleIRExecutorBattlefieldStepHandlers.js';
import type { GameContext } from '../../context.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../resolution/index.js';
import {
  attachOracleIrResumeMetadata,
  findSkippedOracleStep,
  isOracleIrPlayerChoiceGap,
} from '../oracleIrServerPromptResumeUtils.js';
import { isOracleIrStepClaimedByQueuedPrompt } from '../oracleIrServerPromptClaimedSteps.js';
import { createActionLikeBatch } from '../oracleIrActionLikeBatch.js';

function zoneCards(state: any, playerId: string, zone: 'hand' | 'graveyard'): any[] {
  const fromZones = state?.zones?.[playerId]?.[zone];
  if (Array.isArray(fromZones) && fromZones.length > 0) return fromZones;
  const player = (Array.isArray(state?.players) ? state.players : []).find((entry: any) => String(entry?.id || '') === playerId);
  return Array.isArray(player?.[zone]) ? player[zone] : [];
}

function itemsFrom(cards: readonly any[]): Array<{ id: string; label: string; description?: string; imageUrl?: string }> {
  return cards.map((card) => ({
    id: String(card?.id || ''),
    label: String(card?.name || card?.card?.name || card?.id || 'Card'),
    description: String(card?.type_line || card?.card?.type_line || ''),
    imageUrl: card?.image_uris?.normal || card?.image_uris?.small || card?.card?.image_uris?.normal,
  })).filter((item) => item.id);
}

function collectCandidateSteps(result: OracleIRExecutionResult): OracleEffectStep[] {
  const out: OracleEffectStep[] = [];
  const seen = new Set<string>();
  for (const step of [...(result.skippedSteps || []), ...(result.pendingOptionalSteps || [])]) {
    const key = `${step.kind}:${String((step as any).raw || '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(step);
  }
  return out;
}

function irCtxFor(params: { controller: PlayerID; irCtx?: OracleIRExecutionContext }): OracleIRExecutionContext {
  return {
    ...(params.irCtx || {}),
    controllerId: String(params.irCtx?.controllerId || params.controller),
  } as OracleIRExecutionContext;
}

export function queueActionLikeResidualPromptsFromOracleIRResult(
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

  const sourceName = String(params.sourceName || 'Ability').trim() || 'Ability';
  const sourceId = String(params.sourceId || '').trim() || undefined;
  const irCtx = irCtxFor(params);
  const queued = new Set<string>();

  for (const step of collectCandidateSteps(result)) {
    // Claimed-step guard: skip IR steps a specialized bridge already prompted.
    if (isOracleIrStepClaimedByQueuedPrompt(gameId, step, { sourceId, sourceName })) continue;
    // Kynaios-style land puts already queue KYNAIOS_CHOICE. A second
    // GRAVEYARD_SELECTION of the same hand lands doubles the prompt and land plays.
    if (isEachPlayerMayPutLandFromHandOracleStep(step)) {
      continue;
    }
    if (isEachPlayerMayPutFromHandOracleStep(step) && step.kind === 'move_zone') {
      const key = `may_put:${String(step.raw || '')}`;
      if (queued.has(key)) continue;
      queued.add(key);
      const playerIds = resolvePlayers(state, (step as any).who || { kind: 'each_player' }, irCtx)
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      if (playerIds.length === 0) continue;
      const batchId = `${sourceId || sourceName}:may_put:${String(step.raw || '')}`;
      const resume = attachOracleIrResumeMetadata({} as Record<string, unknown>, result, params);
      createActionLikeBatch(state, {
        id: batchId,
        expectedPlayerIds: playerIds,
        choices: {},
        resumeStepsJson: String(resume.oracleIrResumeStepsJson || '').trim() || undefined,
        choiceStepJson: JSON.stringify([step]),
        controllerId: String(params.controller),
        sourceId,
        sourceName,
      });
      const anyNumber = /\bany number of\b/i.test(String(step.raw || ''));
      for (const playerId of playerIds) {
        const hand = zoneCards(state, playerId, 'hand').filter((card) =>
          cardMatchesEachPlayerPutFromHand(card, String((step as any).what?.text || ''), String(step.raw || '')),
        );
        const offered = itemsFrom(hand);
        const maxPut = anyNumber ? Math.max(1, hand.length) : 1;
        ResolutionQueueManager.addStep(gameId, {
          ...resume,
          type: ResolutionStepType.GRAVEYARD_SELECTION,
          playerId,
          description: `${sourceName}: ${String(step.raw || '').trim()}`,
          // Shared GRAVEYARD_SELECTION picker reused for hand cards: label it as a hand selection.
          title: `${sourceName} — Select from hand`,
          zoneLabel: 'hand',
          emptyMessage: 'No valid cards in hand.',
          mandatory: false,
          sourceId,
          sourceName,
          targetPlayerId: playerId,
          graveyardCards: offered,
          validTargets: offered,
          minSelections: 0,
          maxSelections: maxPut,
          minTargets: 0,
          maxTargets: maxPut,
          destination: 'battlefield',
          oracleIrChoiceStepJson: JSON.stringify([step]),
          oracleIrControllerId: params.controller,
          oracleIrSourceId: sourceId,
          oracleIrSourceName: sourceName,
          oracleIrActionLikeBatchId: batchId,
        } as any);
      }
      continue;
    }

    if (
      step.kind === 'sacrifice'
      && String((step as any).who?.kind || '') === 'each_opponent'
      && (
        (step as any).optional === true
        || /\bof their choice\b/i.test(String(step.raw || ''))
        || /\bchooses?\b/i.test(String(step.raw || ''))
      )
    ) {
      const key = `each_opp_sac:${String(step.raw || '')}`;
      if (queued.has(key)) continue;
      queued.add(key);
      const playerIds = resolvePlayers(state, (step as any).who, irCtx)
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      const built = buildSacrificeTargetSelectionOptions(state, step, irCtx);
      if (!built || playerIds.length === 0) continue;
      const batchId = `${sourceId || sourceName}:each_opp_sac:${String(step.raw || '')}`;
      const resume = attachOracleIrResumeMetadata({} as Record<string, unknown>, result, params);
      createActionLikeBatch(state, {
        id: batchId,
        expectedPlayerIds: playerIds,
        choices: {},
        resumeStepsJson: String(resume.oracleIrResumeStepsJson || '').trim() || undefined,
        choiceStepJson: JSON.stringify([step]),
        controllerId: String(params.controller),
        sourceId,
        sourceName,
      });
      for (const playerId of playerIds) {
        const validTargets = (built.options || []).filter((option) => {
          const perm = ((state?.battlefield || []) as any[]).find((entry) => String(entry?.id || '') === option.id);
          return String(perm?.controller || '') === playerId;
        });
        if (validTargets.length === 0 && (step as any).optional === true) {
          createActionLikeBatch(state, {
            ...(state.oracleIrActionLikeBatches?.[batchId] || {
              id: batchId,
              expectedPlayerIds: playerIds,
              choices: {},
            }),
            choices: {
              ...((state.oracleIrActionLikeBatches?.[batchId] || {}).choices || {}),
              [playerId]: [],
            },
          });
          continue;
        }
        ResolutionQueueManager.addStep(gameId, {
          ...resume,
          type: ResolutionStepType.TARGET_SELECTION,
          playerId,
          description: `${sourceName}: ${String(step.raw || '').trim()}`,
          mandatory: (step as any).optional !== true,
          sourceId,
          sourceName,
          validTargets,
          targetTypes: ['permanent'],
          minTargets: (step as any).optional === true ? 0 : 1,
          maxTargets: 1,
          oracleIrChoiceStepJson: JSON.stringify([step]),
          oracleIrControllerId: params.controller,
          oracleIrSourceId: sourceId,
          oracleIrSourceName: sourceName,
          oracleIrActionLikeBatchId: batchId,
        } as any);
      }
    }
  }

  for (const gap of result.automationGaps || []) {
    if (!isOracleIrPlayerChoiceGap(gap)) continue;
    const step = findSkippedOracleStep(result, gap);
    if (!step) continue;
    if (isOracleIrStepClaimedByQueuedPrompt(gameId, step, { sourceId, sourceName })) continue;

    const isTapUntapChosenCreatureType =
      step.kind === 'tap_or_untap' &&
      /\bof the creature type of your choice\b/i.test(String(step.raw || (step.target as any)?.text || ''));
    if (step.kind === 'choose_creature_type' || isTapUntapChosenCreatureType) {
      const key = `creature_type:${String(step.raw || '')}`;
      if (queued.has(key)) continue;
      queued.add(key);
      const chooser = resolvePlayers(state, (step as any).who || { kind: 'you' }, irCtx)[0] || params.controller;
      ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
        type: ResolutionStepType.CREATURE_TYPE_CHOICE,
        playerId: chooser,
        description: `${sourceName}: ${String(step.raw || 'Choose a creature type')}`,
        mandatory: (step as any).optional !== true,
        sourceId,
        sourceName,
        oracleIrChoiceStepJson: JSON.stringify([step]),
        oracleIrChooseCreatureTypeResume: true,
        oracleIrControllerId: params.controller,
        oracleIrSourceId: sourceId,
        oracleIrSourceName: sourceName,
      } as any, result, params) as any);
      continue;
    }

    if (step.kind === 'player_choice' && String((gap.metadata as any)?.choice || '') === 'choose_permanents') {
      const key = `choose_perms:${String(step.raw || '')}`;
      if (queued.has(key)) continue;
      queued.add(key);
      const availableIds = Array.isArray((gap.metadata as any)?.availableIds)
        ? ((gap.metadata as any).availableIds as unknown[]).map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      if (availableIds.length === 0) continue;
      const maxCount = Math.max(0, Math.min(availableIds.length, Number((gap.metadata as any)?.maxCount ?? availableIds.length) || 0));
      const minCount = Math.max(0, Math.min(maxCount, Number((gap.metadata as any)?.minCount ?? 0) || 0));
      const validTargets = availableIds
        .map((id) => ((state.battlefield || []) as any[]).find((p: any) => String(p?.id || '') === id))
        .filter(Boolean)
        .map((p: any) => ({
          id: String(p.id),
          label: String(p.card?.name || p.name || p.id),
          description: String(p.card?.type_line || ''),
          imageUrl: p.card?.image_uris?.small || p.card?.image_uris?.normal,
        }));
      if (validTargets.length === 0) continue;
      const allSteps = Array.isArray((result as any)?.steps) ? (result as any).steps : [];
      const stepIdx = allSteps.indexOf(step);
      const remainingSteps = stepIdx >= 0 ? allSteps.slice(stepIdx) : [step];
      const tk = Number((irCtx as any)?.timesKicked ?? (irCtx as any)?.kickerPaidCount ?? ((irCtx as any)?.wasKicked ? 1 : 0));
      ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
        type: ResolutionStepType.TARGET_SELECTION,
        playerId: params.controller,
        description: `${sourceName}: ${String(step.raw || '').trim()}`,
        mandatory: true,
        sourceId,
        sourceName,
        validTargets,
        targetTypes: ['permanent'],
        minTargets: minCount,
        maxTargets: maxCount,
        targetDescription: `up to ${maxCount} permanent(s)`,
        oracleIrChoiceStepJson: JSON.stringify(remainingSteps),
        oracleIrPlayerChoiceKind: 'choose_permanents',
        oracleIrControllerId: params.controller,
        oracleIrSourceId: sourceId,
        oracleIrSourceName: sourceName,
        ...(Number.isFinite(tk) && tk > 0 ? { oracleIrTimesKicked: tk } : {}),
      } as any, result, params) as any);
      continue;
    }

    if (step.kind === 'player_choice' && /\ban opponent chooses\b/i.test(String(step.raw || ''))) {
      const key = `among:${String(step.raw || '')}`;
      if (queued.has(key)) continue;
      queued.add(key);
      const actor = resolvePlayers(state, (step as any).who || { kind: 'target_opponent' }, irCtx)[0]
        || String(irCtx.targetOpponentId || '').trim()
        || resolvePlayers(state, { kind: 'each_opponent' }, irCtx)[0]
        || '';
      if (!actor) continue;
      const pool = [
        ...((result.lastMovedCards || []) as any[]),
        ...(((result as any).lastRevealedCards || params.irCtx?.lastRevealedCards || []) as any[]),
      ];
      let fromControllerGraveyard = false;
      if (pool.length === 0) {
        const boundIds = Array.from(new Set([
          ...(Array.isArray((irCtx.selectorContext as any)?.chosenObjectIds) ? (irCtx.selectorContext as any).chosenObjectIds : []),
          ...(Array.isArray((irCtx as any)?.targetIds) ? (irCtx as any).targetIds : []),
        ].map((id: unknown) => String(id || '').trim()).filter(Boolean)));
        if (boundIds.length > 0) {
          const gy = zoneCards(state, String(params.controller), 'graveyard');
          const matched = gy.filter((card: any) => boundIds.includes(String(card?.id || '')));
          if (matched.length > 0) {
            pool.push(...matched);
            fromControllerGraveyard = true;
          }
        }
      }
      const unique = Array.from(new Map(pool.map((card) => [String(card?.id || ''), card])).values()).filter((card) => card?.id);
      // Empty pool (search found nothing, or the choice was already answered and the pool was consumed):
      // keep the prompt but require 0 selections so an empty answer is accepted and resolution resumes.
      const countMatch = String(step.raw || '').match(/\b(one|two|three|four|\d+)\b/i);
      const countWord = String(countMatch?.[1] || 'one').toLowerCase();
      const countMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
      const requestedCount = countMap[countWord] || Number.parseInt(countWord, 10) || 1;
      const count = unique.length > 0 ? Math.min(requestedCount, unique.length) : 0;
      const offered = itemsFrom(unique);
      ResolutionQueueManager.addStep(gameId, attachOracleIrResumeMetadata({
        type: ResolutionStepType.GRAVEYARD_SELECTION,
        playerId: actor,
        description: `${sourceName}: ${String(step.raw || '').trim()}`,
        title: fromControllerGraveyard
          ? `${sourceName} — Select from graveyard`
          : `${sourceName} — Select from revealed cards`,
        zoneLabel: fromControllerGraveyard ? 'graveyard' : 'revealed cards',
        emptyMessage: fromControllerGraveyard ? 'No valid cards in graveyard.' : 'No valid cards available.',
        mandatory: (step as any).optional !== true,
        sourceId,
        sourceName,
        graveyardCards: offered,
        validTargets: offered,
        minSelections: count,
        maxSelections: count,
        minTargets: count,
        maxTargets: count,
        destination: 'hand',
        oracleIrChoiceStepJson: JSON.stringify([step]),
        oracleIrControllerId: params.controller,
        oracleIrSourceId: sourceId,
        oracleIrSourceName: sourceName,
        ...(fromControllerGraveyard
          ? {
              oracleIrResumeSelectorContext: {
                opponentSubsetChoiceAnswered: true,
                targetedGraveyardCardIds: unique.map((card: any) => String(card.id)),
              },
            }
          : {}),
      } as any, result, params) as any);
    }
  }
}
