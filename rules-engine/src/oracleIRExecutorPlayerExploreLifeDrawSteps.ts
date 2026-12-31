// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: buildExploreDecisionFromStep, applyExploreStep, applyManifestDreadStep,
// applyConniveStep, applyRegisterLoseGameReplacementStep, applyGainLifeStep,
// applyLoseLifeStep, applyAddPlayerCounterStep, applyDoublePlayerCountersStep,
// applyDrawStep (+ exclusive resolveDynamicDrawAmount/readPower/resolveSourcePower).
// Public entries: buildExploreDecisionFromStep, applyExploreStep, applyManifestDreadStep,
// applyConniveStep, applyRegisterLoseGameReplacementStep, applyGainLifeStep,
// applyLoseLifeStep, applyAddPlayerCounterStep, applyDoublePlayerCountersStep, applyDrawStep.

import { resolveLifeGainDeltaFromHook } from './lifeGainReplacementHook';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { buildEffectBridgeOptions } from './oracleIRExecutorDamageTransitionCommit';
import { collectForEachReferenceBattlefieldPermanentIds } from './oracleIRExecutorForEachQuantity';
import type { ModifyPtRuntime } from './oracleIRExecutorModifyPtStepHandlers';
import {
  permanentHasSubtype,
  permanentIsCreature,
  readPermanentPower,
} from './oracleIRExecutorPlayerAddManaAmount';
import { resolveStepAmountForPlayer, withDiscardLedgerFlags } from './oracleIRExecutorPlayerStepShared';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';
import { isAppliedEmptyLifeLossSelector } from './oracleIRExecutorLoseLifeEmptySelector';
import {
  adjustLife,
  adjustPlayerCounter,
  drawCardsForPlayer,
  getCardManaValue,
  quantityToNumber,
  readPlayerZoneCards,
  isConditionalPlayerSelector,
  resolvePlayers,
  resolveVotesReceivedQuantity,
} from './oracleIRExecutorPlayerUtils';
import { resolveVariableAmount } from './oracleIRExecutorPlayerVariableAmount';
import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';
export { buildExploreDecisionFromStep, applyExploreStep, applyManifestDreadStep } from './oracleIRExecutorExploreManifestDreadSteps';
export { applyConniveStep } from './oracleIRExecutorConniveStep';

function readPower(value: any): number {
  if (!value) return 0;
  if (typeof value.effectivePower === 'number') return value.effectivePower;
  let power = typeof value.basePower === 'number' ? value.basePower : undefined;
  if (typeof power !== 'number') {
    const rawPower = value.card?.power ?? value.power;
    power = typeof rawPower === 'string' ? Number.parseInt(rawPower, 10) : Number(rawPower);
  }
  if (!Number.isFinite(power)) power = 0;
  const counters = (value.counters || {}) as Record<string, number>;
  power += Math.max(0, Number(counters['+1/+1']) || 0);
  power -= Math.max(0, Number(counters['-1/-1']) || 0);
  return power;
}

function resolveSourcePower(state: GameState, ctx: OracleIRExecutionContext): number | null {
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId) return null;
  const source = ((state.battlefield || []) as any[]).find((perm) => String(perm?.id || '').trim() === sourceId);
  return source ? Math.max(0, readPower(source)) : null;
}

function resolveDynamicDrawAmount(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'draw' }>,
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime
): number | null {
  const amountRaw = String((step.amount as any)?.raw || '').trim().toLowerCase();
  if (/the milled card'?s mana value/.test(amountRaw)) {
    const milled = [
      ...(Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : []),
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ];
    if (milled.length > 0) {
      const manaValue = getCardManaValue(milled[milled.length - 1]);
      if (manaValue !== null) return manaValue;
    }
  }

  const fromShared = resolveOracleQuantity(state, ctx.controllerId, step.amount, ctx, {
    whereX: step.whereX,
    runtime,
  });
  if (fromShared !== null) return fromShared;

  if (step.amount.kind === 'source_power') return resolveSourcePower(state, ctx);
  if (step.amount.kind === 'greatest_power_among_creatures_you_control') {
    const controllerId = String(ctx.controllerId || '').trim();
    const excludeSubtype = step.amount.excludeSubtype;
    const powers = ((state.battlefield || []) as any[])
      .filter((permanent) => String(permanent?.controller || '').trim() === controllerId)
      .filter(permanentIsCreature)
      .filter((permanent) => !permanentHasSubtype(permanent, excludeSubtype))
      .map(readPermanentPower)
      .filter((value): value is number => value !== null);
    return powers.length > 0 ? Math.max(0, ...powers) : 0;
  }
  if (step.amount.kind === 'votes_received') {
    return resolveVotesReceivedQuantity(state, String(ctx.controllerId || ''), step.amount);
  }
  if (step.amount.kind === 'votes_for_choice') {
    const fromState = Number(
      (state as any)?.lastVoteResults?.[String(step.amount.choice || '').toLowerCase()] ??
        (state as any)?.voteResults?.[String(step.amount.choice || '').toLowerCase()]
    );
    if (Number.isFinite(fromState)) {
      const multiplier = Number.isFinite(Number(step.amount.multiplier))
        ? Math.max(0, Math.trunc(Number(step.amount.multiplier)))
        : 1;
      return Math.max(0, Math.floor(fromState * multiplier));
    }
  }
  return quantityToNumber(step.amount, ctx);
}

export function applyRegisterLoseGameReplacementStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'register_lose_game_replacement' }>,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID,
): PlayerStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped lose-game replacement registration (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const drawCount = Math.max(0, Number(step.drawCount) || 0);
  const lifeTotal = Math.max(0, Number(step.lifeTotal) || 0);
  const sourceName = String(ctx.sourceName || '').trim() || 'Unknown source';
  const nextState = { ...(state as any) } as GameState;
  const pending = Array.isArray((nextState as any).pendingLoseGameReplacements)
    ? [...(nextState as any).pendingLoseGameReplacements]
    : [];

  for (const playerId of players) {
    pending.push({
      playerId,
      drawCount,
      lifeTotal,
      sourceName,
      expiresAt: step.expiresAt || 'end_of_turn',
    });
  }

  (nextState as any).pendingLoseGameReplacements = pending;
  return {
    applied: true,
    state: nextState,
    log: [`Registered lose-the-game replacement for ${players.join(', ')}`],
  };
}

function readExiledPermanentPower(entry: any): number {
  const numeric = Number(
    entry?.effectivePower ?? entry?.power ?? entry?.basePower ?? entry?.card?.power,
  );
  return Number.isFinite(numeric) ? Math.max(0, Math.floor(numeric)) : 0;
}

export function applyGainLifeStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'gain_life' }>,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID,
  runtime?: ModifyPtRuntime,
  evaluateWhereX?: (
    state: GameState,
    controllerId: PlayerID,
    whereRaw: string,
    targetCreatureId?: string,
    ctx?: OracleIRExecutionContext,
    runtime?: ModifyPtRuntime
  ) => number | null
): PlayerStepHandlerResult {
  if (step.who.kind === 'each_controller_of_those') {
    const amountIsItsManaValue =
      (step.amount.kind === 'reference_amount' && /^its mana value$/i.test(String(step.amount.raw || ''))) ||
      (step.amount.kind === 'object_stat' && step.amount.stat === 'mana_value');
    if (amountIsItsManaValue) {
      const cards = [
        ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
        ...(Array.isArray((ctx as any).lastDestroyedPermanents) ? (ctx as any).lastDestroyedPermanents : []),
      ] as any[];
      if (cards.length > 0) {
        let nextState = state;
        const log: string[] = [];
        let totalGained = 0;
        const replayMutations: OracleIRReplayMutation[] = [];
        for (const card of cards) {
          const playerId = String(card?.controller || card?.controllerId || controllerId || '').trim() as PlayerID;
          const amount = Math.max(0, getCardManaValue(card) ?? (Number(card?.cmc ?? card?.manaValue ?? 0) || 0));
          if (!playerId || amount <= 0) continue;
          const delta = resolveLifeGainDeltaFromHook(nextState, playerId, amount);
          if (delta === 0) continue;
          const result = adjustLife(nextState, playerId, delta);
          nextState = result.state;
          log.push(...result.log);
          totalGained += delta;
          replayMutations.push({ kind: 'adjustLife', playerId, delta });
        }
        if (totalGained > 0) {
          return {
            applied: true,
            state: nextState,
            log,
            count: totalGained,
            replayMutations,
          };
        }
      }
    }
  }

  if (
    step.amount?.kind === 'object_stat' &&
    step.amount.stat === 'power' &&
    (step.amount.subject === 'it' || step.amount.subject === 'that_creature') &&
    step.who?.kind === 'target_player'
  ) {
    const exiledSnapshots = Array.isArray(runtime?.lastMovedCards) && runtime.lastMovedCards.length > 0
      ? runtime.lastMovedCards
      : Array.isArray(ctx.lastMovedCards)
        ? ctx.lastMovedCards
        : [];
    if (exiledSnapshots.length > 1) {
      let nextState = state;
      const log: string[] = [];
      const replayMutations: OracleIRReplayMutation[] = [];
      let totalGained = 0;
      for (const snapshot of exiledSnapshots) {
        const playerId = String(snapshot?.controller || snapshot?.controllerId || '').trim() as PlayerID;
        const amount = readExiledPermanentPower(snapshot);
        if (!playerId || amount <= 0) continue;
        const delta = resolveLifeGainDeltaFromHook(nextState, playerId, amount);
        if (delta === 0) continue;
        const result = adjustLife(nextState, playerId, delta);
        nextState = result.state;
        log.push(...result.log);
        totalGained += delta;
        replayMutations.push({ kind: 'adjustLife', playerId, delta });
      }
      if (totalGained > 0) {
        return {
          applied: true,
          state: nextState,
          log,
          count: totalGained,
          replayMutations,
        };
      }
    }
  }

  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped life gain (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  let nextState = state;
  const log: string[] = [];
  let lastCount = 0;
  const replayMutations: OracleIRReplayMutation[] = [];
  for (const playerId of players) {
    const amount =
      resolveStepAmountForPlayer(state, controllerId, step.amount, ctx, playerId, {
        whereX: step.whereX,
        runtime,
      }) ??
      resolveVariableAmount(state, controllerId, step.amount, ctx, runtime, evaluateWhereX);
    if (amount === null) {
      return {
        applied: false,
        message: `Skipped life gain (unknown amount): ${step.raw}`,
        reason: 'unknown_amount',
        options: { classification: 'ambiguous' },
      };
    }
    // CR 616 / 614: life-gain replacement effects (Angel of Vitality, doublers, reversal).
    const delta = resolveLifeGainDeltaFromHook(nextState, playerId, amount);
    lastCount = delta > 0 ? delta : amount;
    if (delta === 0) continue;
    const result = adjustLife(nextState, playerId, delta);
    nextState = result.state;
    log.push(...result.log);
    replayMutations.push({ kind: 'adjustLife', playerId, delta });
  }

  return {
    applied: true,
    state: nextState,
    log,
    count: lastCount,
    ...(replayMutations.length > 0 ? { replayMutations } : {}),
  };
}

export function applyLoseLifeStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'lose_life' }>,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID,
  runtime?: ModifyPtRuntime,
  evaluateWhereX?: (
    state: GameState,
    controllerId: PlayerID,
    whereRaw: string,
    targetCreatureId?: string,
    ctx?: OracleIRExecutionContext,
    runtime?: ModifyPtRuntime
  ) => number | null
): PlayerStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    if (isAppliedEmptyLifeLossSelector(step.who) || isConditionalPlayerSelector(step.who)) {
      return {
        applied: true,
        state,
        log: [`No matching players: ${step.raw}`],
      };
    }
    return {
      applied: false,
      message: `Skipped life loss (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  let nextState = state;
  const log: string[] = [];
  let totalLifeLost = 0;
  const replayMutations: OracleIRReplayMutation[] = [];
  const firstAmount =
    resolveStepAmountForPlayer(state, controllerId, step.amount, ctx, players[0], {
      whereX: step.whereX,
      runtime,
    }) ??
    resolveVariableAmount(state, controllerId, step.amount, ctx, runtime, evaluateWhereX);
  if (
    step.optional === true
    && ctx?.interactivePlayerChoices
    && firstAmount !== null
    && firstAmount > 0
  ) {
    return {
      applied: false,
      message: `Deferred optional life payment (requires player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: {
        classification: 'player_choice',
        metadata: { lifeAmount: firstAmount },
      },
    };
  }
  for (const playerId of players) {
    const amount =
      playerId === players[0] && firstAmount !== null
        ? firstAmount
        : resolveStepAmountForPlayer(state, controllerId, step.amount, ctx, playerId, {
            whereX: step.whereX,
            runtime,
          }) ??
          resolveVariableAmount(state, controllerId, step.amount, ctx, runtime, evaluateWhereX);
    if (amount === null) {
      return {
        applied: false,
        message: `Skipped life loss (unknown amount): ${step.raw}`,
        reason: 'unknown_amount',
        options: { classification: 'ambiguous' },
      };
    }

    const playerBefore = nextState.players.find((player) => player.id === playerId) as any;
    const previousLife = Number(playerBefore?.life);
    const result = adjustLife(nextState, playerId, -amount);
    nextState = result.state;
    log.push(...result.log);

    const playerAfter = nextState.players.find((player) => player.id === playerId) as any;
    const nextLife = Number(playerAfter?.life);
    if (Number.isFinite(previousLife) && Number.isFinite(nextLife)) {
      totalLifeLost += Math.max(0, previousLife - nextLife);
    }
    if (amount > 0) {
      replayMutations.push({ kind: 'adjustLife', playerId, delta: -amount });
    }
  }

  return {
    applied: true,
    state: nextState,
    log,
    count: totalLifeLost,
    ...(replayMutations.length > 0 ? { replayMutations } : {}),
  };
}

export function applyAddPlayerCounterStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_player_counter' }>,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID,
  runtime?: ModifyPtRuntime,
  evaluateWhereX?: (
    state: GameState,
    controllerId: PlayerID,
    whereRaw: string,
    targetCreatureId?: string,
    ctx?: OracleIRExecutionContext,
    runtime?: ModifyPtRuntime
  ) => number | null
): PlayerStepHandlerResult {
  const amount = resolveVariableAmount(state, controllerId, step.amount, ctx, runtime, evaluateWhereX);
  if (amount === null) {
    return {
      applied: false,
      message: `Skipped player counter addition (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped player counter addition (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  let nextState = state;
  const log: string[] = [];
  for (const playerId of players) {
    const result = adjustPlayerCounter(nextState, playerId, step.counter, amount);
    log.push(...result.log);
    if (!result.applied) {
      return {
        applied: false,
        message: log.join('\n') || `Skipped player counter addition (failed to apply): ${step.raw}`,
        reason: 'failed_to_apply',
      };
    }
    nextState = result.state;
  }

  return { applied: true, state: nextState, log };
}

function collectPlayerCounters(player: any, state: GameState, playerId: PlayerID): Record<string, number> {
  const counters: Record<string, number> = { ...((player?.counters || {}) as Record<string, number>) };
  const assign = (counter: string, value: unknown) => {
    const amount = Math.max(0, Number(value) || 0);
    if (amount > 0) counters[counter] = Math.max(amount, Number(counters[counter]) || 0);
  };
  assign('poison', player?.poisonCounters ?? (state as any)?.poisonCounters?.[playerId]);
  assign('energy', player?.energyCounters ?? player?.energy);
  assign('experience', player?.experienceCounters ?? player?.experience ?? (state as any)?.experienceCounters?.[playerId]);
  assign('rad', player?.radCounters);
  assign('ticket', player?.ticketCounters);
  return Object.fromEntries(
    Object.entries(counters)
      .map(([counter, amount]) => [counter, Math.max(0, Number(amount) || 0)] as const)
      .filter(([, amount]) => amount > 0)
  );
}

export function applyDoublePlayerCountersStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'double_player_counters' }>,
  ctx: OracleIRExecutionContext
): PlayerStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped player counter doubling (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  let nextState = state;
  const log: string[] = [];
  for (const playerId of players) {
    const player = nextState.players.find((candidate) => candidate.id === playerId) as any;
    const counters = collectPlayerCounters(player, nextState, playerId);
    for (const [counter, amount] of Object.entries(counters)) {
      const result = adjustPlayerCounter(nextState, playerId, counter, amount);
      log.push(...result.log);
      if (!result.applied) {
        return {
          applied: false,
          message: log.join('\n') || `Skipped player counter doubling (failed to apply): ${step.raw}`,
          reason: 'failed_to_apply',
        };
      }
      nextState = result.state;
    }
  }

  return { applied: true, state: nextState, log };
}

export function applyDrawStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'draw' }>,
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime
): PlayerStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    if (isConditionalPlayerSelector(step.who)) {
      return { applied: true, state, log: [], count: 0 };
    }
    return {
      applied: false,
      message: `Skipped draw (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  let nextState = state;
  const log: string[] = [];
  let lastCount = 0;
  let lastAntecedentBattlefieldPermanentIds: string[] | undefined;
  const replayMutations: OracleIRReplayMutation[] = [];
  const allDrawnCards: any[] = [];
  const bridgeOptions = buildEffectBridgeOptions(ctx, 'draw');
  let ledgerRecordedViaBridge = false;
  for (const playerId of players) {
    const amount =
      resolveStepAmountForPlayer(state, ctx.controllerId, step.amount, ctx, playerId, {
        whereX: step.whereX,
        runtime,
      }) ?? resolveDynamicDrawAmount(state, step, {
        ...ctx,
        selectorContext: { ...(ctx.selectorContext || {}), targetPlayerId: playerId },
      }, runtime);
    if (amount === null) {
      return {
        applied: false,
        message: `Skipped draw (unknown amount): ${step.raw}`,
        reason: 'unknown_amount',
        options: { classification: 'ambiguous' },
      };
    }
    if (step.amount?.kind === 'reference_amount') {
      const antecedentIds = collectForEachReferenceBattlefieldPermanentIds(
        state,
        ctx.controllerId,
        String(step.amount.raw || ''),
        ctx,
        { runtime, targetPlayerId: playerId },
      );
      if (antecedentIds.length > 0) {
        lastAntecedentBattlefieldPermanentIds = [...antecedentIds];
      }
    }
    lastCount = amount;
    const playerBeforeDraw = (nextState.players || []).find((entry: any) => String(entry?.id || '').trim() === playerId) as any;
    const handIdsBeforeDraw = new Set(
      readPlayerZoneCards(nextState, playerId, playerBeforeDraw, 'hand')
        .map((card: any) => String(card?.id || '').trim())
        .filter(Boolean),
    );
    const result = drawCardsForPlayer(nextState, playerId, amount, bridgeOptions);
    if (result.halted) {
      return withDiscardLedgerFlags({
        applied: true,
        state: nextState,
        log,
        count: 0,
      }, ledgerRecordedViaBridge);
    }
    nextState = result.state;
    log.push(...result.log);
    if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;
    if (amount > 0) {
      const playerAfterDraw = (nextState.players || []).find((entry: any) => String(entry?.id || '').trim() === playerId) as any;
      const drawnCards = readPlayerZoneCards(nextState, playerId, playerAfterDraw, 'hand')
        .filter((card: any) => { const id = String(card?.id || '').trim(); return Boolean(id) && !handIdsBeforeDraw.has(id); });
      allDrawnCards.push(...drawnCards);
      const drawnCardIds = drawnCards.map((card: any) => String(card?.id || '').trim());
      replayMutations.push({
        kind: 'drawCards',
        playerId,
        count: amount,
        ...(drawnCardIds.length > 0 ? { drawnCardIds } : {}),
      });
    }
  }

  return withDiscardLedgerFlags({
    applied: true,
    state: nextState,
    log,
    count: lastCount,
    ...(lastAntecedentBattlefieldPermanentIds
      ? { lastAntecedentBattlefieldPermanentIds }
      : {}),
    ...(allDrawnCards.length > 0 ? { lastMovedCards: allDrawnCards } : {}),
    ...(replayMutations.length > 0 ? { replayMutations } : {}),
  }, ledgerRecordedViaBridge);
}
