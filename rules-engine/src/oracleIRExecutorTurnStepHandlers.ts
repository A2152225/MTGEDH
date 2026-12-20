import { GamePhase, GameStep, type ExtraTurnEffect, type GameState, type PlayerID, type SkipNextCombatPhaseEffect, type SkipNextDrawStepEffect, type SkipNextTurnEffect } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { exileAllSpellsAndAbilitiesFromStack } from './oracleIRExecutorZoneOps';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { endTheTurn } from './specialGameMechanics';

type ExtraCombatEffect = {
  readonly source?: string;
  readonly untapAttackers?: boolean;
  readonly followedByAdditionalMain?: boolean;
  readonly createdAt?: number;
};

type StepApplyResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly replayMutations?: readonly OracleIRReplayMutation[];
};

type StepSkipResult = {
  readonly applied: false;
  readonly message: string;
  readonly reason: 'unsupported_player_selector';
};

export type TurnStepHandlerResult = StepApplyResult | StepSkipResult;

export function applyEndTurnStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'end_turn' }>,
  ctx: OracleIRExecutionContext,
): TurnStepHandlerResult {
  const effect = endTheTurn();
  // CR 720 / 514: exile the stack (including uncounterable spells and abilities),
  // remove creatures from combat, then skip straight to cleanup.
  const stackBefore = Array.isArray((state as any).stack) ? [...((state as any).stack as any[])] : [];
  let nextState = clearCombatFlagsFromBattlefield(state);
  const exileResult = exileAllSpellsAndAbilitiesFromStack(nextState, ctx);
  nextState = exileResult.state;
  const leftoverStack = Array.isArray((nextState as any).stack) ? (nextState as any).stack : [];
  if (leftoverStack.length > 0) {
    nextState = { ...(nextState as any), stack: [] } as GameState;
  }

  return {
    applied: true,
    state: {
      ...(nextState as any),
      stack: [],
      phase: GamePhase.ENDING,
      step: GameStep.CLEANUP,
      priorityPasses: 0,
      turnEndingEffect: effect,
    } as GameState,
    log: [`Ended the turn: ${step.raw}`, ...exileResult.log],
    replayMutations: buildEndTurnStackExileReplayMutations(stackBefore, ctx),
  };
}

function buildEndTurnStackExileReplayMutations(
  stackBefore: readonly any[],
  ctx: OracleIRExecutionContext,
): OracleIRReplayMutation[] {
  const mutations: OracleIRReplayMutation[] = [];
  for (const stackObject of stackBefore) {
    const stackItemId = String(stackObject?.id || '').trim();
    if (!stackItemId) continue;
    const ownerId = String(
      stackObject?.owner
      || stackObject?.ownerId
      || stackObject?.controller
      || stackObject?.controllerId
      || ctx.controllerId
      || '',
    ).trim();
    if (!ownerId) continue;
    const cardSource = stackObject?.card && typeof stackObject.card === 'object'
      ? stackObject.card
      : stackObject;
    const cardId = String(cardSource?.id || stackItemId).trim() || stackItemId;
    mutations.push({
      kind: 'effectProgramZoneMove',
      playerId: ownerId as PlayerID,
      fromPlayerId: ownerId as PlayerID,
      cardId,
      fromZone: 'stack',
      toZone: 'exile',
      card: {
        ...cardSource,
        id: cardId,
        name: String(cardSource?.name || stackObject?.sourceName || stackObject?.name || stackItemId),
        zone: 'exile',
      },
      stackItemId,
    });
  }
  return mutations;
}

function clearCombatFlagsFromBattlefield(state: GameState): GameState {
  const battlefield = Array.isArray((state as any).battlefield)
    ? ((state as any).battlefield as any[]).map((permanent) => {
        if (!permanent || typeof permanent !== 'object') return permanent;
        const next = { ...permanent };
        delete next.attacking;
        delete next.blocking;
        delete next.blockedBy;
        delete next.combatDamageThisTurn;
        return next;
      })
    : (state as any).battlefield;

  // Set combat explicitly so server Object.assign(state, result.state) clears a prior combat object
  // (delete alone does not overwrite existing keys on the destination).
  return {
    ...(state as any),
    battlefield,
    combatNumber: 0,
    combat: undefined,
  } as GameState;
}

export function applyEndCombatPhaseStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'end_combat_phase' }>,
  ctx: OracleIRExecutionContext
): TurnStepHandlerResult {
  let nextState = clearCombatFlagsFromBattlefield(state);
  const log: string[] = [`Ended the combat phase: ${step.raw}`];

  if (step.exileStack !== false) {
    const exileResult = exileAllSpellsAndAbilitiesFromStack(nextState, ctx);
    nextState = exileResult.state;
    log.push(...exileResult.log);
  }

  // Advance out of combat the same way natural END_COMBAT → postcombat main does.
  nextState = {
    ...(nextState as any),
    phase: GamePhase.POSTCOMBAT_MAIN,
    step: GameStep.MAIN2,
    priorityPasses: 0,
  } as GameState;

  return {
    applied: true,
    state: nextState,
    log,
  };
}

function skipTurnCount(
  step: Extract<OracleEffectStep, { kind: 'skip_next_turn' }>,
  ctx: OracleIRExecutionContext,
): number {
  const amount = step.amount;
  if (!amount) return 1;
  if (amount.kind === 'number') return Math.max(0, Math.floor(Number(amount.value) || 0));
  if (amount.kind === 'x') {
    const x = Number(ctx.xValue);
    return Number.isFinite(x) ? Math.max(0, Math.floor(x)) : 0;
  }
  if (amount.kind === 'reference_amount' && /heads/i.test(String(amount.raw || ''))) {
    const wins = Number((ctx as { coinFlipWinsThisWay?: number }).coinFlipWinsThisWay);
    return Number.isFinite(wins) ? Math.max(0, Math.floor(wins)) : 0;
  }
  return 1;
}

export function applySkipNextTurnStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'skip_next_turn' }>,
  ctx: OracleIRExecutionContext
): TurnStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped skip-next-turn (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const existingEffects = Array.isArray((state as any).skipNextTurnEffects)
    ? ([...(state as any).skipNextTurnEffects] as SkipNextTurnEffect[])
    : [];
  const nextEffects = [...existingEffects];

  const remainingSkips = skipTurnCount(step, ctx);
  for (const playerId of players) {
    nextEffects.push({
      id: `skip-turn-${String(ctx.sourceId || ctx.sourceName || playerId)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      playerId: playerId as PlayerID,
      ...(ctx.sourceId ? { sourceId: ctx.sourceId } : {}),
      ...(ctx.sourceName ? { sourceName: ctx.sourceName } : {}),
      remainingSkips,
    });
  }

  return {
    applied: true,
    state: {
      ...(state as any),
      skipNextTurnEffects: nextEffects,
    } as GameState,
    log: players.map((playerId: string) => `${playerId} skips their next turn`),
  };
}

export function applySkipNextDrawStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'skip_next_draw_step' }>,
  ctx: OracleIRExecutionContext
): TurnStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped skip-next-draw-step (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const existingEffects = Array.isArray((state as any).skipNextDrawStepEffects)
    ? ([...(state as any).skipNextDrawStepEffects] as SkipNextDrawStepEffect[])
    : [];
  const nextEffects = [...existingEffects];

  for (const playerId of players) {
    nextEffects.push({
      id: `skip-draw-${String(ctx.sourceId || ctx.sourceName || playerId)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      playerId: playerId as PlayerID,
      ...(ctx.sourceId ? { sourceId: ctx.sourceId } : {}),
      ...(ctx.sourceName ? { sourceName: ctx.sourceName } : {}),
      remainingSkips: 1,
    });
  }

  return {
    applied: true,
    state: {
      ...(state as any),
      skipNextDrawStepEffects: nextEffects,
    } as GameState,
    log: players.map((playerId: string) => `${playerId} skips their next draw step`),
  };
}

export function applySkipNextCombatPhaseStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'skip_next_combat_phase' }>,
  ctx: OracleIRExecutionContext
): TurnStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped skip-next-combat (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const existingEffects = Array.isArray((state as any).skipNextCombatPhaseEffects)
    ? ([...(state as any).skipNextCombatPhaseEffects] as SkipNextCombatPhaseEffect[])
    : [];
  const nextEffects = [...existingEffects];

  for (const playerId of players) {
    nextEffects.push({
      id: `skip-combat-${String(ctx.sourceId || ctx.sourceName || playerId)}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      playerId: playerId as PlayerID,
      ...(ctx.sourceId ? { sourceId: ctx.sourceId } : {}),
      ...(ctx.sourceName ? { sourceName: ctx.sourceName } : {}),
      remainingSkips: 1,
      ...(step.allCombatPhases ? { allCombatPhases: true, grantedOnTurnNumber: Number((state as any).turnNumber || 0) } : {}),
      ...(step.thisTurn ? { thisTurn: true, grantedOnTurnNumber: Number((state as any).turnNumber || 0) } : {}),
    });
  }

  return {
    applied: true,
    state: {
      ...(state as any),
      skipNextCombatPhaseEffects: nextEffects,
    } as GameState,
    log: players.map((playerId: string) => `${playerId} skips their next combat phase`),
  };
}

export function applyTakeExtraTurn(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'take_extra_turn' }>,
  ctx: OracleIRExecutionContext
): TurnStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped take-extra-turn (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const existingExtraTurns = Array.isArray((state as any).extraTurns)
    ? ([...(state as any).extraTurns] as ExtraTurnEffect[])
    : [];
  const nextExtraTurns = [...existingExtraTurns];
  const afterTurnNumber = Number((state as any).turn || 0);
  const createdAt = Date.now();
  const source = String(ctx.sourceName || ctx.sourceId || '').trim();

  for (const playerId of players) {
    nextExtraTurns.unshift({
      playerId: playerId as PlayerID,
      afterTurnNumber,
      ...(source ? { source } : {}),
      createdAt,
    });
  }

  return {
    applied: true,
    state: {
      ...(state as any),
      extraTurns: nextExtraTurns,
    } as GameState,
    log: players.map((playerId: string) => `${playerId} takes an extra turn after this one`),
  };
}

export function applyAddExtraCombat(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_extra_combat' }>,
  ctx: OracleIRExecutionContext
): TurnStepHandlerResult {
  const existingExtraCombats = Array.isArray((state as any).extraCombats)
    ? ([...(state as any).extraCombats] as ExtraCombatEffect[])
    : [];
  const source = String(ctx.sourceName || ctx.sourceId || '').trim();
  const count = Math.max(1, Math.floor(Number(step.count ?? 1) || 1));
  const extraCombatsToAdd = Array.from({ length: count }, () => ({
    ...(source ? { source } : {}),
    ...(step.followedByAdditionalMain === true ? { followedByAdditionalMain: true } : {}),
    createdAt: Date.now(),
  } as ExtraCombatEffect));

  return {
    applied: true,
    state: {
      ...(state as any),
      extraCombats: [...existingExtraCombats, ...extraCombatsToAdd],
    } as GameState,
    log: [`Added ${count === 1 ? 'an additional combat phase' : `${count} additional combat phases`}${step.followedByAdditionalMain ? ' followed by an additional main phase' : ''}`],
  };
}
