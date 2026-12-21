/**
 * AM-34 commander-canary spell selectors for move_zone steps that had no resolver.
 *  - Shadow of the Grave: "Return to your hand all cards in your graveyard that you cycled or discarded this turn."
 *  - Assimilate the Wounded: "For each opponent, assimilate up to one target creature card from that player's
 *    graveyard that was put there from the battlefield this turn."
 *  - Gift of Perfection: "Assimilate one of the creature cards revealed this way."
 * Public: tryApplyAm34CanarySpellMoveZoneSelectors (returns null to fall through).
 * Leaf must not import oracleIRExecutorMoveZoneStepHandlers.ts.
 */
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOpsTargetedMovers';
import { findBoundCardZoneLocation } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveContextualCardToDestination } from './oracleIRExecutorMoveZoneContextualCardResolvers';
import { resolveRevealedThisWayCardPile } from './oracleIRLedgerCardAccess';
import { getCurrentTurnNumber, readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { assimilateBattlefieldPermanents } from './trekCountBases';

type MoveZoneStep = Extract<OracleEffectStep, { kind: 'move_zone' }>;

const norm = (value: unknown): string =>
  String(value || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();

function whatTextOf(step: MoveZoneStep): string {
  return norm((step.what as { text?: string } | undefined)?.text || '');
}

function chosenIds(ctx: OracleIRExecutionContext): string[] {
  const raw = ctx.selectorContext?.chosenObjectIds;
  return Array.isArray(raw) ? raw.map((id) => String(id || '').trim()).filter(Boolean) : [];
}

function graveyardOf(state: GameState, playerId: string): any[] {
  const player = (state.players || []).find((p: any) => String(p?.id || '').trim() === playerId) as any;
  if (!player) return [];
  const cards = readPlayerZoneCards(state, playerId as PlayerID, player, 'graveyard');
  return Array.isArray(cards) ? cards : [];
}

function typeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || '').toLowerCase();
}

/** Card ids of permanents that appeared on the battlefield after a move (for assimilate stamping). */
function newBattlefieldIds(before: GameState, after: GameState): string[] {
  const known = new Set(((before.battlefield || []) as any[]).map((p) => String(p?.id || '').trim()));
  return ((after.battlefield || []) as any[])
    .map((p) => String(p?.id || '').trim())
    .filter((id) => id && !known.has(id));
}

function tryShadowOfTheGrave(state: GameState, step: MoveZoneStep, ctx: OracleIRExecutionContext): MoveZoneStepHandlerResult | null {
  if (step.to !== 'hand') return null;
  if (!/^all cards (?:from|in) your graveyard that you discarded this turn$/.test(whatTextOf(step))) return null;
  if (!/\bcycled or discarded\b|\bdiscarded\b/.test(norm(step.raw))) return null;
  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  const turn = getCurrentTurnNumber(state);
  const ids = graveyardOf(state, controllerId)
    .filter((card) => {
      const onTurn = Number(card?.discardedOnTurn ?? card?.card?.discardedOnTurn);
      if (!Number.isFinite(onTurn) || onTurn !== turn) return false;
      const by = String(card?.discardedByPlayerId ?? card?.card?.discardedByPlayerId ?? controllerId).trim();
      return by === controllerId;
    })
    .map((card) => String(card?.id || '').trim())
    .filter(Boolean);
  if (ids.length === 0) {
    return { applied: true, state, log: ['No cards you discarded or cycled this turn are in your graveyard'] };
  }
  let nextState = state;
  const log: string[] = [];
  const moved: any[] = [];
  for (const id of ids) {
    const result = moveTargetedCardFromGraveyard(nextState, controllerId as PlayerID, id, { cardType: 'any' }, 'hand');
    if (result.kind !== 'applied') continue;
    nextState = result.state;
    log.push(...result.log);
    moved.push(...(result.movedCards || []));
  }
  return {
    applied: true,
    state: nextState,
    log: log.length > 0 ? log : ['Returned discarded cards to hand'],
    ...(moved.length > 0 ? { lastMovedCards: moved } : {}),
  } as MoveZoneStepHandlerResult;
}

function tryAssimilateFromOpponentGraveyards(state: GameState, step: MoveZoneStep, ctx: OracleIRExecutionContext): MoveZoneStepHandlerResult | null {
  if (step.to !== 'battlefield') return null;
  if (!/^up to one target creature card from that player's graveyard that was put there from the battlefield this turn$/.test(whatTextOf(step))) return null;
  if ((step.who as { kind?: string } | undefined)?.kind !== 'each_opponent') return null;
  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  const turn = getCurrentTurnNumber(state);
  const preferred = chosenIds(ctx);
  const opponents = (state.players || [])
    .map((p: any) => String(p?.id || '').trim())
    .filter((id: string) => id && id !== controllerId);
  let nextState = state;
  const log: string[] = [];
  const assimilated: string[] = [];
  for (const opponentId of opponents) {
    const candidates = graveyardOf(nextState, opponentId).filter((card) => {
      if (!/\bcreature\b/.test(typeLineOf(card))) return false;
      const onTurn = Number(card?.putIntoGraveyardTurn ?? card?.card?.putIntoGraveyardTurn);
      if (!Number.isFinite(onTurn) || onTurn !== turn) return false;
      const fromZone = String(card?.putIntoGraveyardFrom ?? card?.card?.putIntoGraveyardFrom ?? '').toLowerCase();
      return fromZone === 'battlefield';
    });
    if (candidates.length === 0) {
      log.push(opponentId + ' has no creature card put into their graveyard from the battlefield this turn');
      continue;
    }
    // "up to one target": a bound choice wins; otherwise take the only / first qualifying card.
    const picked = candidates.find((card) => preferred.includes(String(card?.id || '').trim())) || candidates[0];
    const cardId = String(picked?.id || '').trim();
    const before = nextState;
    const result = moveTargetedCardFromGraveyard(
      nextState, opponentId as PlayerID, cardId, { cardType: 'creature' }, 'battlefield',
      controllerId as PlayerID, undefined, undefined, undefined,
    );
    if (result.kind !== 'applied') continue;
    nextState = result.state;
    log.push(...result.log);
    const ids = Array.isArray(result.movedPermanentIds) && result.movedPermanentIds.length > 0
      ? result.movedPermanentIds.map((id) => String(id || '').trim()).filter(Boolean)
      : newBattlefieldIds(before, nextState);
    assimilated.push(...ids);
  }
  if (assimilated.length > 0) {
    nextState = assimilateBattlefieldPermanents(nextState, assimilated, String(ctx.sourceId || '').trim() || undefined);
  }
  return {
    applied: true,
    state: nextState,
    log,
    ...(assimilated.length > 0 ? { lastMovedBattlefieldPermanentIds: assimilated } : {}),
  } as MoveZoneStepHandlerResult;
}

function tryAssimilateRevealedCreature(state: GameState, step: MoveZoneStep, ctx: OracleIRExecutionContext): MoveZoneStepHandlerResult | null {
  if (step.to !== 'battlefield' || !(step as { battlefieldAssimilate?: boolean }).battlefieldAssimilate) return null;
  if (!/^one of the creature cards revealed this way$/.test(whatTextOf(step))) return null;
  const controllerId = String(ctx.controllerId || 'p1').trim() || 'p1';
  const preferred = chosenIds(ctx);
  const revealed = resolveRevealedThisWayCardPile(ctx, step);
  const candidates: Array<{ cardId: string; ownerId?: string }> = [];
  for (const card of revealed) {
    const cardId = String(card?.id || '').trim();
    if (!cardId || candidates.some((c) => c.cardId === cardId)) continue;
    const ownerId = String(card?.ownerId || card?.owner || '').trim() || undefined;
    const location = findBoundCardZoneLocation(state, cardId, ownerId);
    if (!location) continue;
    const player = (state.players || []).find((p: any) => p.id === location.playerId) as any;
    const zone = readPlayerZoneCards(state, location.playerId, player, location.zone as any);
    const found = (Array.isArray(zone) ? zone : []).find((entry: any) => String(entry?.id || '').trim() === cardId);
    if (!found || !/\bcreature\b/.test(typeLineOf(found))) continue;
    candidates.push({ cardId, ownerId: ownerId || String(location.playerId) });
  }
  if (candidates.length === 0) {
    return { applied: true, state, log: ['No creature card was revealed this way, so nothing is assimilated'], assimilateNoOp: true } as MoveZoneStepHandlerResult;
  }
  const picked = candidates.find((c) => preferred.includes(c.cardId));
  if (!picked && candidates.length > 1 && ctx.interactivePlayerChoices === true) {
    return {
      applied: false,
      message: 'Skipped move zone (choose one of the creature cards revealed this way): ' + String(step.raw || ''),
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    } as MoveZoneStepHandlerResult;
  }
  const chosen = picked || candidates[0];
  const location = findBoundCardZoneLocation(state, chosen.cardId, chosen.ownerId);
  if (!location) return { applied: true, state, log: ['The revealed creature card is no longer available'] };
  const before = state;
  const result: any = moveContextualCardToDestination(state, location, chosen.cardId, 'battlefield', {
    controllerId: controllerId as PlayerID,
    ctx,
    stepKind: step.kind,
  });
  if (!result || result.kind === 'impossible' || result.applied === false || !result.state) {
    return { applied: true, state, log: ['The revealed creature card could not be assimilated'] };
  }
  let nextState: GameState = result.state;
  const ids = Array.isArray(result.movedPermanentIds) && result.movedPermanentIds.length > 0
    ? result.movedPermanentIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
    : newBattlefieldIds(before, nextState);
  if (ids.length > 0) nextState = assimilateBattlefieldPermanents(nextState, ids, String(ctx.sourceId || '').trim() || undefined);
  return {
    applied: true,
    state: nextState,
    log: [...(Array.isArray(result.log) ? result.log : []), 'Assimilated ' + (ids.join(', ') || chosen.cardId)],
    ...(ids.length > 0 ? { lastMovedBattlefieldPermanentIds: ids } : {}),
  } as MoveZoneStepHandlerResult;
}

export function tryApplyAm34CanarySpellMoveZoneSelectors(
  state: GameState,
  step: MoveZoneStep,
  ctx: OracleIRExecutionContext,
): MoveZoneStepHandlerResult | null {
  if (!step || step.kind !== 'move_zone') return null;
  return tryShadowOfTheGrave(state, step, ctx)
    ?? tryAssimilateFromOpponentGraveyards(state, step, ctx)
    ?? tryAssimilateRevealedCreature(state, step, ctx);
}
