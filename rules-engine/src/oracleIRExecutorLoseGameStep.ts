/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopCoinDieDrawSteps.ts
 * Cluster: applyLoseGameStep — "you lose" / "target player loses the game" /
 *   "each player with exactly N life loses the game"
 * Public: applyLoseGameStep
 * Leaf must not import oracleIRExecutor.ts or oracleIRExecutorMainLoop.ts.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import { playerHasCantLoseEffect } from './winEffectCards';
import { isPlayerStillInGame } from './oracleIRExecutorMainLoopCounterSpellStep';

export type LoseGameStepResult =
  | {
      readonly applied: true;
      readonly state: GameState;
      readonly log: readonly string[];
      readonly replayMutations: readonly OracleIRReplayMutation[];
    }
  | { readonly applied: false; readonly message: string; readonly reason: 'invalid_controller' | 'impossible_action'; readonly options?: { readonly classification: 'invalid_input' } };

export function applyLoseGameStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'lose_game' }>,
  ctx: OracleIRExecutionContext,
): LoseGameStepResult {
  const loseWho = (step as { who?: import('./oracleIR').OraclePlayerSelector }).who;
  const losePlayers = loseWho
    ? [...resolvePlayers(state, loseWho, ctx)]
    : [String(ctx.controllerId || '').trim()].filter(Boolean);
  if (losePlayers.length === 0) {
    if (loseWho) {
      return { applied: true, state, log: [`No player loses the game: ${step.raw}`], replayMutations: [] };
    }
    return {
      applied: false,
      message: `Skipped lose game (controller unavailable): ${step.raw}`,
      reason: 'invalid_controller',
      options: { classification: 'invalid_input' },
    };
  }

  const alreadyLost = new Set(
    (state.players || [])
      .filter((player: any) => player?.hasLost)
      .map((player) => String(player?.id || '').trim())
      .filter(Boolean),
  );
  const losers: string[] = [];
  for (const loseId of losePlayers) {
    const cantLose = playerHasCantLoseEffect(
      loseId as PlayerID,
      (state.battlefield || []) as any,
      state.players as any,
      ((state as any).winLossEffects || []) as any,
    );
    if (cantLose.hasCantLose) continue;
    losers.push(String(loseId));
  }
  if (losers.length === 0) {
    return {
      applied: false,
      message: `Skipped lose game (blocked): ${step.raw}`,
      reason: 'impossible_action',
      options: { classification: 'invalid_input' },
    };
  }

  const loserSet = new Set(losers);
  const newlyLost = losers.filter((loseId) => !alreadyLost.has(loseId));
  const nextPlayers = state.players.map((player) =>
    loserSet.has(String(player.id)) ? ({ ...player, hasLost: true } as typeof player) : player
  );
  let nextState = {
    ...(state as any),
    players: nextPlayers,
  } as GameState;
  const log = losers.map((loseId) => `${loseId} loses the game`);
  const remainingPlayers = nextPlayers.filter(isPlayerStillInGame);
  const winner = remainingPlayers.length === 1 ? String(remainingPlayers[0].id) as PlayerID : undefined;
  if (winner) {
    nextState = {
      ...(nextState as any),
      winner,
      status: 'finished' as any,
      winReason: `${losers.join(', ')} lost the game` as any,
    } as GameState;
    log.push(`${winner} wins the game`);
  }

  const replayMutations: OracleIRReplayMutation[] = newlyLost.map((loseId) => ({
    kind: 'setPlayerHasLost',
    playerId: loseId as PlayerID,
    ...(winner ? { winner } : {}),
  }));
  return { applied: true, state: nextState, log, replayMutations };
}
