/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopMillPtTokenSteps.ts
 * Cluster: Mind Bomb "deals damage to each player equal to 3 minus the number
 *   of cards they discarded this way".
 * Public: tryApplyMindBombDiscardDamage
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { applyDealDamageStep } from './oracleIRExecutorDamageStepHandlers';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';

function discardedCountForPlayer(
  playerId: string,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastDiscardedCards?: readonly any[] },
): number {
  const counts = (ctx as any).lastMovedCountByPlayer;
  if (counts && typeof counts === 'object' && Number.isFinite(Number(counts[playerId]))) {
    return Math.max(0, Number(counts[playerId]) || 0);
  }
  const discarded = [
    ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime!.lastDiscardedCards : []),
    ...(Array.isArray(ctx.lastDiscardedCards) ? ctx.lastDiscardedCards : []),
    ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
  ];
  const seen = new Set<string>();
  return discarded.filter((card) => {
    const id = String(card?.id || '').trim();
    if (id) {
      if (seen.has(id)) return false;
      seen.add(id);
    }
    const owner = String(card?.owner || card?.controller || card?.playerId || card?.discardedBy || '').trim();
    return owner === playerId;
  }).length;
}

export function tryApplyMindBombDiscardDamage(
  state: GameState,
  step: OracleEffectStep,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastDiscardedCards?: readonly any[] },
): { applied: boolean; state?: GameState; log?: readonly string[] } | undefined {
  if (step.kind !== 'deal_damage') return undefined;
  const amountRaw = String((step as any).amount?.raw || step.raw || '');
  if (!/3 minus the number of cards they discarded this way/i.test(amountRaw)) return undefined;

  const players = resolvePlayers(state, { kind: 'each_player' }, ctx);
  let nextState = state;
  const log: string[] = [];
  for (const playerId of players) {
    const amount = Math.max(0, 3 - discardedCountForPlayer(String(playerId), ctx, runtime));
    if (amount <= 0) continue;
    const result = applyDealDamageStep(nextState, {
      ...(step as object),
      amount: { kind: 'number', value: amount },
      target: { kind: 'raw', text: 'target player' },
      who: { kind: 'target_player' },
    } as Extract<OracleEffectStep, { kind: 'deal_damage' }>, {
      ...ctx,
      selectorContext: {
        ...(ctx.selectorContext || {}),
        targetPlayerId: playerId as PlayerID,
      },
    });
    if (result.applied === false || !result.state) {
      return { applied: false, state: nextState, log: [...log, ...(((result as { log?: readonly string[] }).log) || [])] };
    }
    nextState = result.state;
    log.push(...(((result as { log?: readonly string[] }).log) || []));
  }
  return { applied: true, state: nextState, log };
}
