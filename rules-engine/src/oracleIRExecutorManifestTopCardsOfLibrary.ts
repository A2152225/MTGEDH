/**
 * Manifest several cards from the top of your library (CR 701.40):
 *   "manifest the top two cards of your library" (Ethereal Ambush),
 *   "manifest a number of cards from the top of your library equal to the number of counters on it" (Omarthis, Ghostfire Initiate).
 * Each card is put onto the battlefield face down as a 2/2 creature through the same top-card move used by
 * "manifest the top card of your library". Returns undefined when the step is not one of these shapes.
 */
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import type { PlayerID } from '../../shared/src';
import { moveTopCardFromLibrary } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { findBoundCardZoneLocation, getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveContextualCardToDestination } from './oracleIRExecutorMoveZoneContextualCardResolvers';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import { getControllerId } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { getSourceLastKnownPermanent, sourceIdsReferToSamePermanent } from './oracleIRExecutorSourceLastKnown';

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function totalCountersOn(obj: any): number | null {
  if (!obj || typeof obj !== 'object') return null;
  const counters = obj.counters && typeof obj.counters === 'object'
    ? obj.counters
    : (obj.card?.counters && typeof obj.card.counters === 'object' ? obj.card.counters : null);
  if (!counters) return 0;
  let total = 0;
  for (const value of Object.values(counters) as unknown[]) total += Math.max(0, Number(value) || 0);
  return total;
}

/** Counters on the source: live on the battlefield, else its last-known snapshot, else its moved (died) card. */
function sourceCounterTotal(state: any, ctx: any): number | null {
  const sourceId = String(ctx?.sourceId || '').trim();
  const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const live = sourceId
    ? battlefield.find((perm: any) => sourceIdsReferToSamePermanent(String(perm?.id || '').trim(), sourceId))
    : null;
  if (live) return totalCountersOn(live);
  const lastKnown = getSourceLastKnownPermanent(state, ctx);
  if (lastKnown) return totalCountersOn(lastKnown);
  const moved = Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : [];
  const own = moved.find((card: any) => sourceId && (
    sourceIdsReferToSamePermanent(String(card?.id || '').trim(), sourceId)
    || sourceIdsReferToSamePermanent(String(card?.card?.id || '').trim(), sourceId)
  ));
  return own ? totalCountersOn(own) : null;
}

export function tryApplyManifestTopCardsOfLibrary(args: MoveZoneGuardArgs): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState } = args;
  if (step.to !== 'battlefield') return undefined;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  if (/^manifest a card from your hand\.?$/.test(raw)) {
    const playerId = getControllerId(ctx) as PlayerID;
    const player = (nextState.players || []).find((entry: any) => String(entry?.id || '') === String(playerId)) as any;
    const hand = readPlayerZoneCards(nextState, playerId, player, 'hand');
    if (hand.length === 0) {
      return buildAppliedResult({ state: nextState, log: [String(playerId) + ' has no card in hand to manifest'] });
    }
    const chosen = getChosenObjectIds(ctx);
    const preferred = chosen.find((id) => hand.some((card: any) => String(card?.id || card?.card?.id || '').trim() === id));
    if (!preferred && hand.length > 1 && ctx.interactivePlayerChoices === true) {
      return {
        applied: false,
        message: `Skipped move zone (needs a hand card to manifest): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    const targetCard = hand.find((card: any) => String(card?.id || card?.card?.id || '').trim() === preferred) || hand[0]!;
    const targetId = String(targetCard?.id || targetCard?.card?.id || '').trim();
    const location = findBoundCardZoneLocation(nextState, targetId) || { zone: 'hand' as const, playerId };
    const result = moveContextualCardToDestination(nextState, location, targetId, 'battlefield', {
      controllerId: playerId,
      cardType: 'any',
      entersFaceDown: true,
      ctx,
      stepKind: 'move_zone',
    });
    if (result.kind !== 'applied') {
      return buildAppliedResult({ state: nextState, log: [`Could not manifest card from hand: ${step.raw}`] });
    }
    return buildAppliedResult({
      state: result.state,
      log: result.log || [`${String(playerId)} manifested a card from hand`],
      lastMovedCards: [targetCard],
      movedBattlefieldPermanentIds: result.movedPermanentIds,
    });
  }
  if (step.entersFaceDown !== true) return undefined;
  const fixed = raw.match(/^manifest the top (two|three|four|five|six|seven|eight|nine|ten|\d+) cards of your library\.?$/);
  const byCounters = /^manifest a number of cards from the top of your library equal to the number of counters on (?:it|this [a-z]+)\.?$/.test(raw);
  if (!fixed && !byCounters) return undefined;
  let count: number;
  if (fixed) {
    const word = String(fixed[1] || '');
    count = NUMBER_WORDS[word] ?? Number(word);
  } else {
    const total = sourceCounterTotal(nextState, ctx);
    count = total === null ? 0 : total;
  }
  if (!Number.isFinite(count) || count < 0) return undefined;
  const playerId = getControllerId(ctx);
  let working = nextState;
  let manifested = 0;
  for (let i = 0; i < Math.floor(count); i += 1) {
    const result = moveTopCardFromLibrary(working, playerId, 'battlefield', playerId, undefined, true);
    if (result.kind !== 'applied' || (result.movedCards || []).length === 0) break;
    working = result.state;
    manifested += 1;
  }
  return buildAppliedResult({
    state: working,
    log: [String(playerId) + ' manifested ' + manifested + ' card(s) from the top of their library'],
  });
}
