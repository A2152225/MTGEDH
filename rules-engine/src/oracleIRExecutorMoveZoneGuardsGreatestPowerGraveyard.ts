/**
 * Origin parent: rules-engine/src/oracleIRExecutorMoveZoneGuardsAfterLaterNextPuts.ts
 * Cluster: return the creature card in your graveyard with the greatest power
 *   (Desecrator Hag). A unique maximum returns immediately; a tie uses a bound
 *   chosen id among the tied cards, auto-picks in dry-run, or skips
 *   player_choice_required when the live table still needs a choice.
 * Public: tryApplyGreatestPowerGraveyardReturn
 * Leaf must not import oracleIR.ts or oracleIRExecutorMoveZoneStepHandlers.ts.
 */

import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';

const GREATEST_POWER_GY_CREATURE =
  /^the creature card in your graveyard with the greatest power$/i;

function cardPower(card: any): number {
  const raw = card?.power ?? card?.card?.power ?? card?.basePower ?? 0;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function isCreatureCard(card: any): boolean {
  return /\bcreature\b/i.test(String(card?.type_line || card?.card?.type_line || ''));
}

export function tryApplyGreatestPowerGraveyardReturn(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText } = args;
  const what = String(whatText || '').trim();
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();
  if (!GREATEST_POWER_GY_CREATURE.test(what) && !/creature card in your graveyard with the greatest power/i.test(raw)) {
    return undefined;
  }
  if (step.to !== 'hand') return undefined;

  const playerId = String(ctx.controllerId || 'p1') as PlayerID;
  const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  const graveyard = readPlayerZoneCards(nextState, playerId, player, 'graveyard').filter(isCreatureCard);
  if (graveyard.length === 0) {
    return args.finalizeAppliedResult({
      kind: 'applied',
      state: nextState,
      log: [`No creature card in graveyard for ${step.raw}`],
      movedCards: [],
    });
  }

  const maxPower = Math.max(...graveyard.map(cardPower));
  const tied = graveyard.filter((card) => cardPower(card) === maxPower);
  const chosen = getChosenObjectIds(ctx);
  const chosenTied = tied.filter((card) => chosen.includes(String(card?.id || '').trim()));
  let picked = tied.length === 1 ? tied[0] : chosenTied[0];
  if (!picked && tied.length > 1 && ctx.interactivePlayerChoices === true) {
    return {
      applied: false,
      message: `Skipped move zone (needs player card selection): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }
  if (!picked) picked = tied[0];

  const moved = moveTargetedCardFromGraveyard(
    nextState,
    playerId,
    String(picked?.id || ''),
    { cardType: 'creature' },
    'hand',
  );
  if (moved.kind !== 'applied') {
    return {
      applied: false,
      message: `Skipped move zone (graveyard creature unavailable): ${step.raw}`,
      reason: 'impossible_action',
      options: { persist: false },
    };
  }
  return args.finalizeAppliedResult({
    kind: 'applied',
    state: moved.state,
    log: moved.log,
    movedCards: moved.movedCards,
    movedPermanentIds: moved.movedPermanentIds,
  });
}
