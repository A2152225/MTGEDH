import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { adjustLife, resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { resolveVariableAmount } from './oracleIRExecutorPlayerVariableAmount';

type SetLifeResult =
  | { readonly applied: true; readonly state: GameState; readonly log: readonly string[]; readonly replayMutations?: readonly { kind: 'adjustLife'; playerId: PlayerID; delta: number }[] }
  | { readonly applied: false; readonly message: string; readonly reason: 'no_deterministic_target' | 'unknown_amount' | 'unsupported_player_selector'; readonly options?: { classification: 'unsupported' | 'ambiguous' | 'player_choice' } };

function currentLifeOf(state: GameState, playerId: string): number {
  const mapped = (state as any).life;
  if (mapped && typeof mapped === 'object' && typeof mapped[playerId] === 'number') {
    return Number(mapped[playerId]);
  }
  const player = (state.players || []).find((entry) => String(entry?.id || '') === String(playerId));
  return typeof (player as any)?.life === 'number' ? Number((player as any).life) : 0;
}

/**
 * CR 118.5: "life total becomes N" is a life-gain or life-loss event for the difference.
 */
export function applySetLifeStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'set_life' }>,
  ctx: OracleIRExecutionContext,
  controllerId: PlayerID,
): SetLifeResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped set-life (no deterministic target): ${step.raw}`,
      reason: 'no_deterministic_target',
      options: { classification: 'unsupported' },
    };
  }

  const resolved = resolveVariableAmount(state, controllerId, step.amount as any, ctx, undefined);
  if (resolved === null || !Number.isFinite(resolved)) {
    return {
      applied: false,
      message: `Skipped set-life (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }
  const total = Math.floor(Number(resolved));

  let nextState = state;
  const log: string[] = [];
  const replayMutations: { kind: 'adjustLife'; playerId: PlayerID; delta: number }[] = [];
  for (const playerId of players) {
    const current = currentLifeOf(nextState, playerId);
    const delta = total - current;
    if (delta === 0) {
      log.push(`${playerId}'s life total is already ${total}`);
      continue;
    }
    const result = adjustLife(nextState, playerId as PlayerID, delta);
    nextState = result.state;
    log.push(...result.log);
    log.push(`${playerId}'s life total becomes ${total}`);
    replayMutations.push({ kind: 'adjustLife', playerId: playerId as PlayerID, delta });
  }

  return {
    applied: true,
    state: nextState,
    log,
    replayMutations,
  };
}
