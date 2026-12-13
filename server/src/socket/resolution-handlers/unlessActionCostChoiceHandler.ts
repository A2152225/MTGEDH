/**
 * socket/resolution-handlers/unlessActionCostChoiceHandler.ts
 *
 * Answers the pay-vs-sacrifice OPTION_CHOICE queued by oracleIrServerUnlessActionCostPrompts
 * ("sacrifice it unless you return / discard / sacrifice / tap / exile ..."), then the follow-up pick of
 * which objects pay the cost when there are more candidates than needed. A random discard is picked here;
 * the chosen ids are persisted as 'unlessActionCostResolve' for replay.
 *
 * Public entry symbols: tryHandleUnlessActionCostChoice.
 *
 * Must not import resolution.ts.
 */

import type { Server } from 'socket.io';
import { appendEvent } from '../../db/index.js';
import {
  describeUnlessActionCost,
  isUnlessActionCostPayable,
  listUnlessActionCostCandidates,
  type UnlessActionCost,
  type UnlessActionCostCandidate,
} from '../../../../rules-engine/src/oracleIRExecutorUnlessActionCost.js';
import { resolveUnlessActionCostOutcome } from '../../state/modules/unlessActionCostPayment.js';
import { queueDiscardTriggeredAbilities, queueDiscardTriggeredGraveyardCastAbilities } from '../resolutionDiscardTriggerUtils.js';
import { buildMadnessOptionChoiceStep } from '../madnessCastOffer.js';
import { appendQueuedResolutionPromptEvent } from '../resolutionCloneQueuedPromptUtils.js';
import { ResolutionQueueManager, ResolutionStepType } from '../../state/resolution/index.js';
import type { ResolutionStep, ResolutionStepResponse } from '../../state/resolution/index.js';
import { debugWarn } from '../../utils/debug.js';
import { broadcastGame, emitToPlayer, getPlayerName } from '../util.js';
import { extractOptionChoiceSelectionId, extractOptionChoiceSelectionIds } from './resolutionOptionChoiceSelectionIds.js';

function pickRandom(candidates: readonly UnlessActionCostCandidate[], count: number): string[] {
  const pool = candidates.map((c) => c.id);
  const picked: string[] = [];
  while (picked.length < count && pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length);
    picked.push(pool.splice(idx, 1)[0]);
  }
  return picked;
}

function selectionIsValid(cost: UnlessActionCost, candidates: readonly UnlessActionCostCandidate[], ids: readonly string[]): boolean {
  const chosen = candidates.filter((c) => ids.includes(c.id));
  if (chosen.length !== new Set(ids).size) return false;
  if (typeof cost.totalPowerAtLeast === 'number') {
    return chosen.length > 0 && chosen.reduce((sum, c) => sum + Math.max(0, c.power), 0) >= cost.totalPowerAtLeast;
  }
  return chosen.length === cost.count;
}

async function finish(
  io: Server,
  game: any,
  gameId: string,
  args: { playerId: string; permanentId: string; cost: UnlessActionCost; paid: boolean; ids: string[]; sourceName: string; resolvedStepId: string; declineStepsJson: string; declineRaw: string },
): Promise<void> {
  const outcome = resolveUnlessActionCostOutcome(game as any, args);
  const used = outcome.used;
  const costText = describeUnlessActionCost(args.cost);
  io.to(gameId).emit('chat', {
    id: 'm_' + Date.now(),
    gameId,
    from: 'system',
    message: args.paid
      ? getPlayerName(game, args.playerId) + ' keeps ' + args.sourceName + ' (' + costText + ').'
      : (args.declineStepsJson
        ? getPlayerName(game, args.playerId) + " doesn't " + costText + ' (' + args.sourceName + ': ' + (args.declineRaw || 'decline effect') + ').'
        : getPlayerName(game, args.playerId) + ' sacrifices ' + args.sourceName + " (didn't " + costText + ').'),
    ts: Date.now(),
  });
  try {
    await appendEvent(gameId, (game as any).seq || 0, 'unlessActionCostResolve', {
      playerId: args.playerId,
      permanentId: args.permanentId,
      resolvedStepId: args.resolvedStepId,
      cost: args.cost,
      paid: args.paid,
      ids: args.paid ? used : [],
      ...(args.declineStepsJson ? { declineStepsJson: args.declineStepsJson, sourceName: args.sourceName } : {}),
    });
  } catch (err) {
    debugWarn(1, '[Resolution] Failed to persist unlessActionCostResolve event:', err);
  }
  // Discards paid as the cost take the live discard path: madness offer, then "whenever you discard" triggers.
  if (outcome.madnessExiled.length > 0) {
    const madnessSteps = outcome.madnessExiled.map((exiledCard) => ResolutionQueueManager.addStep(gameId, {
      ...buildMadnessOptionChoiceStep({ playerId: args.playerId, exiledCard, discarded: exiledCard }),
    } as any));
    try {
      appendQueuedResolutionPromptEvent(game, gameId, { playerId: args.playerId, sourceId: args.permanentId, queuedResolutionSteps: madnessSteps.map((s: any) => ({ ...s })) });
    } catch (err) {
      debugWarn(1, '[Resolution] Failed to persist unless-cost madness prompt:', err);
    }
  }
  if (outcome.discarded.length > 0) {
    queueDiscardTriggeredAbilities(game, gameId, args.playerId, outcome.discarded, args.playerId);
    queueDiscardTriggeredGraveyardCastAbilities(game, gameId, args.playerId, outcome.discarded);
  }
  if (typeof (game as any).bumpSeq === 'function') (game as any).bumpSeq();
  broadcastGame(io, game, gameId);
}

function queueSelection(gameId: string, step: any, playerId: string, cost: UnlessActionCost, candidates: readonly UnlessActionCostCandidate[], sourceName: string): void {
  const byPower = typeof cost.totalPowerAtLeast === 'number';
  ResolutionQueueManager.addStep(gameId, {
    type: ResolutionStepType.OPTION_CHOICE,
    playerId,
    description: sourceName + ': choose what to use to ' + describeUnlessActionCost(cost) + '.',
    mandatory: true,
    sourceId: step.permanentId,
    sourceName,
    permanentId: step.permanentId,
    options: candidates.map((c) => ({ id: c.id, label: c.name, description: c.name })),
    minSelections: byPower ? 1 : cost.count,
    maxSelections: byPower ? candidates.length : cost.count,
    unlessActionCostSelection: true,
    unlessActionCost: cost,
    ...(step.unlessActionCostDeclineStepsJson ? { unlessActionCostDeclineStepsJson: step.unlessActionCostDeclineStepsJson, unlessActionCostDeclineRaw: step.unlessActionCostDeclineRaw } : {}),
  } as any);
}

/** Handles unlessActionCostChoice / unlessActionCostSelection OPTION_CHOICE answers; false for other steps. */
export async function tryHandleUnlessActionCostChoice(
  io: Server,
  game: any,
  gameId: string,
  step: ResolutionStep,
  response: ResolutionStepResponse,
): Promise<boolean> {
  const stepData = step as any;
  if (stepData?.unlessActionCostChoice !== true && stepData?.unlessActionCostSelection !== true) return false;
  const playerId = String(response.playerId || stepData.playerId || '');
  const permanentId = String(stepData.permanentId || '').trim();
  const cost = stepData.unlessActionCost as UnlessActionCost | undefined;
  const permanent = ((game?.state?.battlefield || []) as any[]).find((p) => String(p?.id || '') === permanentId);
  if (!cost || !permanent) {
    debugWarn(1, '[Resolution] unlessActionCostChoice: source or cost missing (' + permanentId + ')');
    broadcastGame(io, game, gameId);
    return true;
  }
  const sourceName = String(stepData.sourceName || permanent?.card?.name || 'Permanent');
  const candidates = listUnlessActionCostCandidates(game.state, playerId, cost, permanentId);
  const base = {
    playerId, permanentId, cost, sourceName, resolvedStepId: String(stepData.id || ''),
    declineStepsJson: String(stepData.unlessActionCostDeclineStepsJson || ''),
    declineRaw: String(stepData.unlessActionCostDeclineRaw || ''),
  };

  if (stepData.unlessActionCostSelection === true) {
    const ids = extractOptionChoiceSelectionIds(response.selections);
    if (response.cancelled || ids.length === 0) {
      await finish(io, game, gameId, { ...base, paid: false, ids: [] });
      return true;
    }
    if (!selectionIsValid(cost, candidates, ids)) {
      emitToPlayer(io, playerId as any, 'error', { code: 'INVALID_SELECTION', message: 'Choose a valid way to ' + describeUnlessActionCost(cost) + '.' });
      queueSelection(gameId, stepData, playerId, cost, candidates, sourceName);
      broadcastGame(io, game, gameId);
      return true;
    }
    await finish(io, game, gameId, { ...base, paid: true, ids });
    return true;
  }

  const choiceId = String(extractOptionChoiceSelectionId(response.selections) || '').toLowerCase();
  const wantsPay = !response.cancelled && choiceId === 'pay_cost';
  if (!wantsPay || !isUnlessActionCostPayable(candidates, cost)) {
    await finish(io, game, gameId, { ...base, paid: false, ids: [] });
    return true;
  }
  if (cost.random) {
    await finish(io, game, gameId, { ...base, paid: true, ids: pickRandom(candidates, cost.count) });
    return true;
  }
  if (typeof cost.totalPowerAtLeast === 'number' || candidates.length > cost.count) {
    queueSelection(gameId, stepData, playerId, cost, candidates, sourceName);
    broadcastGame(io, game, gameId);
    return true;
  }
  await finish(io, game, gameId, { ...base, paid: true, ids: candidates.slice(0, cost.count).map((c) => c.id) });
  return true;
}
