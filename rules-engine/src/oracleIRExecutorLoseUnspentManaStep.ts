/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopLibraryTurnControlSteps.ts
 * Cluster: each player loses all unspent mana.
 * Public: applyLoseUnspentManaStep
 * Leaf must not import oracleIRExecutorMainLoop.ts.
 */

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';
import { createEmptyManaPool } from './types/mana';

export function applyLoseUnspentManaStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'lose_unspent_mana' }>,
  ctx: OracleIRExecutionContext,
): {
  applied: boolean;
  state?: GameState;
  log?: string[];
  message?: string;
  reason?: 'unsupported_player_selector';
} {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return { applied: false, message: `Skipped lose unspent mana (no players): ${step.raw}`, reason: 'unsupported_player_selector' };
  }
  const manaPoolRecord: Record<string, any> = { ...(((state as any).manaPool || {}) as any) };
  const nextPlayers = (state.players || []).map((player: any) => {
    if (!players.includes(player.id)) return player;
    const emptied = createEmptyManaPool();
    manaPoolRecord[player.id] = emptied;
    return { ...player, manaPool: emptied };
  });
  return {
    applied: true,
    state: { ...(state as any), players: nextPlayers, manaPool: manaPoolRecord } as GameState,
    log: [`${players.join(', ')} lose all unspent mana`],
  };
}
