/**
 * Origin parent: rules-engine/src/oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: optional each-player / each-opponent / each-other-player puts from
 *   hand onto the battlefield (Show and Tell, Hypergenesis, Iwamori, Tempting Wurm).
 * Public: tryApplyMoveZoneGuardsFromEachPlayerPutFromHand,
 *   cardMatchesEachPlayerPutFromHand
 */

import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { isEachPlayerMayPutFromHandOracleStep } from './oracleIRPerPlayerOptional';
import { resolvePlayers } from './oracleIRExecutorPlayerResolvePlayers';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveTargetedCardFromHand } from './oracleIRExecutorZoneOps';

const PERMANENT_TYPES = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle'] as const;

function typeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || card?.typeLine || '').toLowerCase();
}

export function cardMatchesEachPlayerPutFromHand(card: any, whatText: string, raw: string): boolean {
  const text = `${whatText} ${raw}`.toLowerCase();
  const typeLine = typeLineOf(card);
  if (!typeLine) return false;
  if (/\blegendary\b/.test(text) && !/\blegendary\b/.test(typeLine)) return false;
  const wanted = PERMANENT_TYPES.filter((type) => new RegExp(`\\b${type}s?\\b`).test(text));
  if (wanted.length === 0) {
    return PERMANENT_TYPES.some((type) => typeLine.includes(type));
  }
  return wanted.some((type) => typeLine.includes(type));
}

function choiceBound(ctx: MoveZoneGuardArgs['ctx']): boolean {
  return Array.isArray((ctx as any)?.selectorContext?.chosenObjectIds);
}

function findHandOwner(
  state: MoveZoneGuardArgs['nextState'],
  cardId: string,
): { playerId: PlayerID; card: any } | undefined {
  for (const player of state.players || []) {
    const playerId = String((player as any)?.id || '').trim() as PlayerID;
    if (!playerId) continue;
    const hand = readPlayerZoneCards(state, playerId, player as any, 'hand');
    const card = hand.find((entry) => String(entry?.id || '').trim() === cardId);
    if (card) return { playerId, card };
  }
  return undefined;
}

export function tryApplyMoveZoneGuardsFromEachPlayerPutFromHand(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText, finalizeAppliedResult } = args;
  if (step.to !== 'battlefield') return undefined;
  if (!isEachPlayerMayPutFromHandOracleStep(step)) return undefined;

  const raw = String(step.raw || '');
  const what = String(whatText || (step.what as any)?.text || '');
  const players = resolvePlayers(nextState, ((step as any).who || { kind: 'each_player' }) as any, ctx)
    .map((id) => String(id || '').trim())
    .filter(Boolean) as PlayerID[];
  const anyNumber = /\bany number of\b/i.test(`${what} ${raw}`);
  const chosen = getChosenObjectIds(ctx);
  const bound = choiceBound(ctx);

  const picks: Array<{ playerId: PlayerID; card: any }> = [];
  if (bound) {
    for (const cardId of chosen) {
      const found = findHandOwner(nextState, cardId);
      if (!found) continue;
      if (!players.includes(found.playerId)) continue;
      if (!cardMatchesEachPlayerPutFromHand(found.card, what, raw)) continue;
      picks.push(found);
    }
  } else if (ctx.interactivePlayerChoices === true) {
    return undefined;
  } else {
    for (const playerId of players) {
      const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
      const matching = readPlayerZoneCards(nextState, playerId, player, 'hand')
        .filter((card) => cardMatchesEachPlayerPutFromHand(card, what, raw));
      const selected = anyNumber ? matching : matching.slice(0, 1);
      for (const card of selected) picks.push({ playerId, card });
    }
  }

  let working = nextState;
  const moved: any[] = [];
  const movedPermanentIds: string[] = [];
  for (const pick of picks) {
    const result = moveTargetedCardFromHand(
      working,
      pick.playerId,
      String(pick.card?.id || ''),
      'any',
      'battlefield',
      pick.playerId,
    );
    if (result.kind !== 'applied') continue;
    working = result.state;
    moved.push(pick.card);
    movedPermanentIds.push(...(result.movedPermanentIds || []));
  }

  return finalizeAppliedResult({
    kind: 'applied',
    state: working,
    log: moved.length > 0
      ? [`Put ${moved.length} card(s) from hand onto the battlefield: ${raw}`]
      : [`No cards put from hand onto the battlefield: ${raw}`],
    lastMovedCards: moved,
    movedCards: moved,
    movedPermanentIds,
    lastMovedBattlefieldPermanentIds: movedPermanentIds,
  });
}
