/**
 * Per-player graveyard reanimation & opponent-split graveyard-to-hand move_zone guards:
 * - Enslaved Horror: "each other player may return a creature card from their graveyard to the battlefield"
 * - Sepulchral Primordial: "for each opponent, you may put up to one target creature card from that player's graveyard onto the battlefield under your control"
 * - Deliver Unto Evil: "Leave the chosen cards in your graveyard and put the rest into your hand"
 */
import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getChosenObjectIds, getControllerId } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';

function cardIdOf(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function isCreatureCard(card: any): boolean {
  const tl = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
  return /\bcreature\b/i.test(tl);
}

export function tryApplyPerPlayerGraveyardMoveZoneGuard(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText } = args;
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const what = String(whatText || '').trim().toLowerCase();
  const controllerId = getControllerId(ctx) as PlayerID;
  const chosen = new Set(getChosenObjectIds(ctx));

  // 1. Enslaved Horror: each other player may return a creature card from their graveyard to the battlefield
  if (
    step.to === 'battlefield' &&
    (/each other player may return a creature card from their graveyard to the battlefield/.test(raw) ||
      (what === 'a creature card from their graveyard' && (step.who as any)?.kind === 'each_opponent'))
  ) {
    const opponents = resolvePlayers(nextState, { kind: 'each_opponent' }, ctx);
    let working = nextState;
    const moved: any[] = [];
    for (const oppId of opponents) {
      const player = (working.players || []).find((p: any) => String(p?.id || '') === String(oppId)) as any;
      const gy = readPlayerZoneCards(working, oppId as PlayerID, player, 'graveyard');
      const creatures = gy.filter(isCreatureCard);
      if (creatures.length === 0) continue;
      const pick = creatures.find((c) => chosen.has(cardIdOf(c))) || creatures[0]!;
      const r = moveTargetedCardFromGraveyard(working, oppId as PlayerID, cardIdOf(pick), { cardType: 'creature' }, 'battlefield', oppId as PlayerID);
      if (r.kind === 'applied') {
        working = r.state;
        moved.push(pick);
      }
    }
    return buildAppliedResult({
      state: working,
      log: [`Opponents returned ${moved.length} creature card(s) from their graveyards to the battlefield`],
      lastMovedCards: moved,
    });
  }

  // 2. Sepulchral Primordial: for each opponent, put up to one creature card from that player's graveyard onto the battlefield under your control
  if (
    step.to === 'battlefield' &&
    /for each opponent, you may put up to one target creature card from that player's graveyard onto the battlefield under your control/.test(raw)
  ) {
    const opponents = resolvePlayers(nextState, { kind: 'each_opponent' }, ctx);
    let working = nextState;
    const moved: any[] = [];
    for (const oppId of opponents) {
      const player = (working.players || []).find((p: any) => String(p?.id || '') === String(oppId)) as any;
      const gy = readPlayerZoneCards(working, oppId as PlayerID, player, 'graveyard');
      const creatures = gy.filter(isCreatureCard);
      if (creatures.length === 0) continue;
      const pick = creatures.find((c) => chosen.has(cardIdOf(c))) || creatures[0]!;
      const r = moveTargetedCardFromGraveyard(working, oppId as PlayerID, cardIdOf(pick), { cardType: 'creature' }, 'battlefield', controllerId);
      if (r.kind === 'applied') {
        working = r.state;
        moved.push(pick);
      }
    }
    return buildAppliedResult({
      state: working,
      log: [`Put ${moved.length} creature card(s) from opponents' graveyards onto the battlefield under ${controllerId}'s control`],
      lastMovedCards: moved,
    });
  }

  // 3. Deliver Unto Evil: Leave the chosen cards in your graveyard and put the rest into your hand
  if (
    step.to === 'hand' &&
    /leave the chosen cards in your graveyard and put the rest into your hand/.test(raw)
  ) {
    const player = (nextState.players || []).find((p: any) => String(p?.id || '') === String(controllerId)) as any;
    const gy = readPlayerZoneCards(nextState, controllerId, player, 'graveyard');
    const hand = readPlayerZoneCards(nextState, controllerId, player, 'hand');
    const explicitTargetedIds = Array.isArray((ctx.selectorContext as any)?.targetedGraveyardCardIds)
      ? ((ctx.selectorContext as any).targetedGraveyardCardIds as unknown[]).map((id) => String(id || '').trim()).filter(Boolean)
      : [];
    const targeted = explicitTargetedIds.length > 0
      ? gy.filter((c) => explicitTargetedIds.includes(cardIdOf(c)))
      : (chosen.size > 0 ? gy.filter((c) => chosen.has(cardIdOf(c))).slice(0, 4) : gy.slice(0, 4));
    if (targeted.length === 0) {
      return buildAppliedResult({ state: nextState, log: ['No graveyard cards to return to hand'] });
    }
    // When the opponent interactively chose cards to leave in graveyard, return the rest;
    // otherwise fall back to leaving the first 2 in graveyard.
    const toReturn = explicitTargetedIds.length > 0
      ? targeted.filter((c) => !chosen.has(cardIdOf(c)))
      : targeted.slice(Math.min(2, targeted.length));
    const returnIds = new Set(toReturn.map(cardIdOf));
    const nextGy = gy.filter((c) => !returnIds.has(cardIdOf(c)));
    const nextHand = [...hand, ...toReturn.map((c) => ({ ...c, zone: 'hand' }))];
    writePlayerZoneCards(nextState, controllerId, player, 'graveyard', nextGy);
    writePlayerZoneCards(nextState, controllerId, player, 'hand', nextHand);
    return buildAppliedResult({
      state: nextState,
      log: [`Returned ${toReturn.length} card(s) from graveyard to hand`],
      lastMovedCards: toReturn,
    });
  }

  return undefined;
}
