/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopLateSteps.ts
 * Cluster: applySetDayNightStep and applyRepeatForAttackingOpponentsStep
 * Public: applySetDayNightStep, applyRepeatForAttackingOpponentsStep,
 *   resolveEachOpponentAttackingThatPlayer
 * Leaf must not import oracleIRExecutor.ts or oracleIRExecutorMainLoop.ts.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext, OracleIRExecutionOptions, OracleIRExecutionResult } from './oracleIRExecutionTypes';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';

export type DayNightStepResult =
  | {
      readonly applied: true;
      readonly state: GameState;
      readonly log: readonly string[];
      readonly replayMutations: readonly OracleIRReplayMutation[];
    }
  | { readonly applied: false; readonly message: string; readonly reason: 'impossible_action' };

export type RepeatAttackingOpponentsResult =
  | {
      readonly applied: true;
      readonly state: GameState;
      readonly log: readonly string[];
      readonly replayMutations: readonly OracleIRReplayMutation[];
      readonly createdTokenIds?: readonly string[];
    }
  | { readonly applied: false; readonly message: string; readonly reason: 'unsupported_step' | 'impossible_action' };

type RecurseExecutor = (
  state: GameState,
  steps: readonly OracleEffectStep[],
  ctx: OracleIRExecutionContext,
  options: OracleIRExecutionOptions,
) => OracleIRExecutionResult;

function currentDayNight(state: GameState): 'day' | 'night' | '' {
  const raw = String((state as { dayNight?: unknown }).dayNight || '').trim().toLowerCase();
  return raw === 'day' || raw === 'night' ? raw : '';
}

function permanentAttacksPlayer(permanent: unknown, playerId: string): boolean {
  const perm = permanent as {
    attacking?: unknown;
    attackingPlayerId?: unknown;
    defendingPlayer?: unknown;
  } | null;
  if (!perm) return false;
  const attacked = String(
    (typeof perm.attacking === 'string' ? perm.attacking : '')
    || perm.attackingPlayerId
    || perm.defendingPlayer
    || '',
  ).trim();
  return Boolean(attacked) && attacked === playerId;
}

function resolveAttackedPlayerId(state: GameState, ctx: OracleIRExecutionContext): string {
  const enchanted = resolvePlayers(state, { kind: 'enchanted_player' }, ctx);
  if (enchanted.length === 1) return String(enchanted[0]);
  const bound = String(
    ctx.selectorContext?.targetPlayerId
    || ctx.targetPlayerId
    || ctx.attackingPlayerId
    || '',
  ).trim();
  return bound;
}

export function resolveEachOpponentAttackingThatPlayer(
  state: GameState,
  ctx: OracleIRExecutionContext,
): readonly PlayerID[] {
  const attackedPlayerId = resolveAttackedPlayerId(state, ctx);
  if (!attackedPlayerId) return [];
  const controllerId = String(ctx.controllerId || '').trim();
  const opponents = new Set(
    resolvePlayers(state, { kind: 'each_opponent' }, ctx).map((id) => String(id)),
  );
  const attackers = new Set<string>();
  for (const permanent of state.battlefield || []) {
    if (!permanentAttacksPlayer(permanent, attackedPlayerId)) continue;
    const owner = String((permanent as { controller?: unknown }).controller || '').trim();
    if (!owner || owner === controllerId || !opponents.has(owner)) continue;
    attackers.add(owner);
  }
  return [...attackers] as PlayerID[];
}

export function applySetDayNightStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'set_day_night' }>,
): DayNightStepResult {
  const to = step.to === 'day' || step.to === 'night' ? step.to : null;
  if (!to) {
    return {
      applied: false,
      message: `Skipped day/night change (unsupported designation): ${step.raw}`,
      reason: 'impossible_action',
    };
  }
  const previous = currentDayNight(state);
  if (previous === to) {
    return {
      applied: true,
      state,
      log: [`It is already ${to}: ${step.raw}`],
      replayMutations: [],
    };
  }
  const nextState = {
    ...state,
    dayNight: to,
    dayNightState: to,
    day_night: to,
    isDay: to === 'day',
    isNight: to === 'night',
    dayNightChangedThisTurn: true,
    dayNightChangedFrom: previous || null,
    dayNightChangedTo: to,
  } as GameState;
  return {
    applied: true,
    state: nextState,
    log: [`It becomes ${to}`],
    replayMutations: [{ kind: 'setDayNight', to, ...(previous ? { from: previous } : {}) }],
  };
}

export function applyRepeatForAttackingOpponentsStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'repeat_for_attacking_opponents' }>,
  ctx: OracleIRExecutionContext,
  recurse: RecurseExecutor,
  options: OracleIRExecutionOptions,
): RepeatAttackingOpponentsResult {
  const repeated = (step as { repeatedStep?: OracleEffectStep }).repeatedStep;
  if (!repeated || (repeated.kind !== 'create_token' && repeated.kind !== 'draw' && repeated.kind !== 'gain_life')) {
    return {
      applied: false,
      message: `Skipped attacking-opponent repeat (unsupported repeated step): ${step.raw}`,
      reason: 'unsupported_step',
    };
  }
  const opponents = resolveEachOpponentAttackingThatPlayer(state, ctx);
  if (opponents.length === 0) {
    return {
      applied: true,
      state,
      log: [`No opponent attacking that player repeats the action: ${step.raw}`],
      replayMutations: [],
    };
  }

  let nextState = state;
  const log: string[] = [];
  const replayMutations: OracleIRReplayMutation[] = [];
  const createdTokenIds: string[] = [];
  for (const opponentId of opponents) {
    const nested = recurse(
      nextState,
      [{ ...(repeated as object), who: { kind: 'you' } } as OracleEffectStep],
      { ...ctx, controllerId: opponentId },
      options,
    );
    nextState = nested.state;
    log.push(...(nested.log || []));
    if (Array.isArray(nested.replayMutations)) replayMutations.push(...nested.replayMutations);
    if (Array.isArray((nested as { createdTokenIds?: readonly string[] }).createdTokenIds)) {
      createdTokenIds.push(...((nested as { createdTokenIds?: readonly string[] }).createdTokenIds || []));
    }
    if ((nested.skippedSteps || []).length > 0 && (nested.appliedSteps || []).length === 0) {
      return {
        applied: false,
        message: `Skipped attacking-opponent repeat for ${opponentId}: ${step.raw}`,
        reason: 'impossible_action',
      };
    }
  }
  return {
    applied: true,
    state: nextState,
    log,
    replayMutations,
    ...(createdTokenIds.length > 0 ? { createdTokenIds } : {}),
  };
}
