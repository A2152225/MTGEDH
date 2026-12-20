/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoop.ts
 * Cluster: applyOpponentMayCastFromHandCopyOrDrawStep — optional free-cast from
 *   the bound opponent's hand; if they cast, controller copies; if they don't,
 *   controller draws (Cmdr. Troi family). Server queues DISCARD/hand selection.
 * Public: applyOpponentMayCastFromHandCopyOrDrawStep
 * Leaf must not import oracleIRExecutor.ts or oracleIRExecutorMainLoop.ts.
 */

import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { resolvePlayers } from './oracleIRExecutorPlayerResolvePlayers';
import type { GameState } from '../../shared/src';

function readPlayerHand(state: GameState, playerId: string): any[] {
  const zones = (state as any)?.zones?.[playerId];
  if (Array.isArray(zones?.hand) && zones.hand.length > 0) return zones.hand;
  const player = (Array.isArray((state as any)?.players) ? (state as any).players : [])
    .find((entry: any) => String(entry?.id || '') === playerId);
  return Array.isArray(player?.hand) ? player.hand : [];
}

function isCastableSpellCard(card: any): boolean {
  const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  if (!typeLine) return true;
  // Lands are not spells; everything else in hand is castable as a spell for this offer.
  if (/\bland\b/.test(typeLine) && !/\b(creature|artifact|enchantment|planeswalker|battle|instant|sorcery|kindred)\b/.test(typeLine)) {
    return false;
  }
  return true;
}

function activePlayerId(state: GameState): string {
  const stateAny = state as any;
  return String(
    stateAny?.turnPlayer
    || stateAny?.activePlayerId
    || stateAny?.activePlayer
    || (Array.isArray(stateAny?.players) ? stateAny.players[stateAny?.activePlayerIndex || 0]?.id : '')
    || '',
  ).trim();
}

export function applyOpponentMayCastFromHandCopyOrDrawStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'opponent_may_cast_from_hand_copy_or_draw' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult {
  const opponents = resolvePlayers(state, step.who || { kind: 'target_opponent' }, ctx)
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  let opponentId = opponents[0] || '';
  if (step.whoseTurnItIs) {
    const active = activePlayerId(state);
    const matching = opponents.find((id) => id === active);
    if (matching) opponentId = matching;
    else if (active && active !== String(ctx.controllerId || '')) {
      // Activation should already have targeted the active opponent; prefer active if unbound.
      opponentId = active;
    }
  }
  if (!opponentId) {
    return {
      applied: true,
      state,
      log: ['No target opponent to offer a free cast from hand'],
    };
  }

  const hand = readPlayerHand(state, opponentId);
  const eligible = hand.filter(isCastableSpellCard);
  if (eligible.length === 0) {
    // They can't cast → treat as decline: draw for the controller in the same pass.
    const drawAmount = step.drawIfDeclined?.kind === 'number'
      ? Math.max(1, Math.floor(Number(step.drawIfDeclined.value) || 1))
      : 1;
    return {
      applied: false,
      message: `Opponent has no spell to cast from hand; draw ${drawAmount}: ${step.raw}`,
      reason: 'player_choice_required',
      options: {
        classification: 'player_choice',
        metadata: {
          opponentId,
          declineOnly: true,
          drawIfDeclined: drawAmount,
        },
      },
    };
  }

  return {
    applied: false,
    message: `Target opponent may cast a spell from their hand without paying: ${step.raw}`,
    reason: 'player_choice_required',
    options: {
      classification: 'player_choice',
      metadata: {
        opponentId,
        eligibleCount: eligible.length,
      },
    },
  };
}
