/**
 * Origin parent: rules-engine/src/oracleIRExecutorMoveZoneStepHandlers.ts
 * Cluster: leftover later-follow-next library/hand/battlefield puts —
 *   Doomsday chosen library top, All Suns' Dawn / Rogues' Gallery /
 *   Revival Experiment graveyard returns, Dispersal greatest-MV bounce,
 *   Patriarch's Bidding chosen-type returns, Riptide third-from-top, and
 *   Remove Enchantments bounce.
 * Public: tryApplyMoveZoneGuardsFromLaterFollowNextPuts
 */

import type { PlayerID } from '../../shared/src';
import type { MoveZoneGuardArgs } from './oracleIRExecutorMoveZoneGuardArgs';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { getChosenObjectIds } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveTargetedCardFromGraveyard } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';

function cardId(card: any): string {
  return String(card?.id || card?.card?.id || '').trim();
}

function typeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || '').toLowerCase();
}

function colorsOf(card: any): string[] {
  const colors = Array.isArray(card?.colors) ? card.colors : Array.isArray(card?.card?.colors) ? card.card.colors : [];
  if (colors.length > 0) return colors.map((color: unknown) => String(color || '').toUpperCase());
  const mana = String(card?.mana_cost || card?.card?.mana_cost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((color) => mana.includes(`{${color}}`));
}

function manaValueOf(perm: any): number {
  const card = perm?.card || perm;
  const raw = card?.cmc ?? card?.manaValue ?? perm?.manaValue;
  if (Number.isFinite(Number(raw))) return Number(raw);
  const mana = String(card?.mana_cost || '');
  return [...mana.matchAll(/\{([^}]+)\}/g)].reduce((sum, match) => {
    const token = String(match[1] || '');
    return sum + (/^\d+$/.test(token) ? Number(token) : 1);
  }, 0);
}

function tryReturnGyByColors(
  args: MoveZoneGuardArgs,
  creatureOnly: boolean,
): MoveZoneStepHandlerResult | undefined {
  const { nextState, ctx, step } = args;
  const playerId = String(ctx.controllerId || 'p1') as PlayerID;
  const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  const gy = readPlayerZoneCards(nextState, playerId, player, 'graveyard');
  const chosen = new Set(getChosenObjectIds(ctx));
  const moved: any[] = [];
  let working = nextState;
  for (const color of ['W', 'U', 'B', 'R', 'G']) {
    const match = gy.find((card) => {
      if (moved.some((entry) => cardId(entry) === cardId(card))) return false;
      if (chosen.size > 0 && !chosen.has(cardId(card))) return false;
      if (creatureOnly && !/\bcreature\b/i.test(typeLineOf(card))) return false;
      return colorsOf(card).includes(color);
    });
    if (!match) continue;
    const result = moveTargetedCardFromGraveyard(working, playerId, cardId(match), { cardType: 'any' }, 'hand');
    if (result.kind !== 'applied') continue;
    working = result.state;
    moved.push(match);
  }
  return buildAppliedResult({
    state: working,
    log: [`Returned ${moved.length} graveyard card(s) by color`],
    lastMovedCards: moved,
  });
}

function tryReturnGyByPermanentTypes(args: MoveZoneGuardArgs): MoveZoneStepHandlerResult | undefined {
  const { nextState, ctx } = args;
  const playerId = String(ctx.controllerId || 'p1') as PlayerID;
  const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
  const gy = readPlayerZoneCards(nextState, playerId, player, 'graveyard');
  const moved: any[] = [];
  let working = nextState;
  for (const type of ['artifact', 'creature', 'enchantment', 'land', 'planeswalker']) {
    const match = gy.find((card) =>
      !moved.some((entry) => cardId(entry) === cardId(card)) && typeLineOf(card).includes(type),
    );
    if (!match) continue;
    const result = moveTargetedCardFromGraveyard(working, playerId, cardId(match), { cardType: 'any' }, 'battlefield', playerId);
    if (result.kind !== 'applied') continue;
    working = result.state;
    moved.push(match);
  }
  return buildAppliedResult({
    state: working,
    log: [`Returned ${moved.length} graveyard card(s) by permanent type`],
    lastMovedCards: moved,
  });
}

export function tryApplyMoveZoneGuardsFromLaterFollowNextPuts(
  args: MoveZoneGuardArgs,
): MoveZoneStepHandlerResult | undefined {
  const { step, ctx, nextState, whatText } = args;
  const what = String(whatText || '').trim();
  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim();

  if (step.to === 'library' && step.libraryPlacement === 'top' && /^the chosen cards$/i.test(what)) {
    const playerId = String(ctx.controllerId || 'p1') as PlayerID;
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const chosen = getChosenObjectIds(ctx);
    const zones: Array<'library' | 'graveyard' | 'hand'> = ['library', 'graveyard', 'hand'];
    const found: any[] = [];
    for (const zone of zones) {
      const cards = readPlayerZoneCards(nextState, playerId, player, zone);
      for (const id of chosen) {
        const match = cards.find((card) => cardId(card) === id);
        if (match && !found.some((card) => cardId(card) === id)) found.push(match);
      }
    }
    const movingIds = new Set(found.map(cardId));
    for (const zone of zones) {
      const cards = readPlayerZoneCards(nextState, playerId, player, zone).filter((card) => !movingIds.has(cardId(card)));
      writePlayerZoneCards(nextState, playerId, player, zone, cards);
    }
    const library = readPlayerZoneCards(nextState, playerId, player, 'library');
    writePlayerZoneCards(nextState, playerId, player, 'library', [...found, ...library]);
    return buildAppliedResult({
      state: nextState,
      log: [`Put ${found.length} chosen card(s) on top of the library`],
      lastMovedCards: found,
    });
  }

  if (step.to === 'hand' && /up to one target (?:creature )?card of each color from your graveyard/i.test(what)) {
    return tryReturnGyByColors(args, /creature card/i.test(what));
  }
  if (step.to === 'battlefield' && /up to one card of each permanent type from your graveyard/i.test(what)) {
    return tryReturnGyByPermanentTypes(args);
  }
  if (step.to === 'battlefield' && /all creature cards of a type chosen this way from their graveyard/i.test(what)) {
    const players = resolvePlayers(nextState, { kind: 'each_player' }, ctx);
    const chosenTypes = [
      ...((ctx as any).chosenCreatureTypes || []),
      ...((ctx as any).chosenCardTypes || []),
      String((ctx as any).chosenCreatureType || ''),
    ].map((value) => String(value || '').toLowerCase()).filter(Boolean);
    let working = nextState;
    const moved: any[] = [];
    for (const playerId of players) {
      const player = (working.players || []).find((entry) => String(entry?.id || '') === String(playerId)) as any;
      const gy = readPlayerZoneCards(working, playerId as PlayerID, player, 'graveyard');
      for (const card of gy) {
        if (!/\bcreature\b/i.test(typeLineOf(card))) continue;
        if (chosenTypes.length > 0 && !chosenTypes.some((type) => typeLineOf(card).includes(type))) continue;
        const result = moveTargetedCardFromGraveyard(working, playerId as PlayerID, cardId(card), { cardType: 'creature' }, 'battlefield', playerId as PlayerID);
        if (result.kind !== 'applied') continue;
        working = result.state;
        moved.push(card);
      }
    }
    return buildAppliedResult({
      state: working,
      log: [`Returned ${moved.length} creature card(s) of the chosen type(s)`],
      lastMovedCards: moved,
    });
  }
  if (step.to === 'hand' && /greatest mana value among permanents they control/i.test(what)) {
    const opponents = resolvePlayers(nextState, { kind: 'each_opponent' }, ctx);
    let working = nextState;
    const moved: any[] = [];
    for (const playerId of opponents) {
      const permanents = ((working.battlefield || []) as any[]).filter((perm) =>
        String(perm?.controller || '') === String(playerId) && !/\bland\b/i.test(typeLineOf(perm?.card || perm)),
      );
      const chosen = [...permanents].sort((a, b) => manaValueOf(b) - manaValueOf(a))[0];
      if (!chosen) continue;
      working = {
        ...(working as any),
        battlefield: ((working.battlefield || []) as any[]).filter((perm) => String(perm?.id || '') !== String(chosen.id)),
      } as typeof working;
      const player = (working.players || []).find((entry) => String(entry?.id || '') === String(playerId)) as any;
      const card = chosen.card || chosen;
      writePlayerZoneCards(working, playerId as PlayerID, player, 'hand', [
        ...readPlayerZoneCards(working, playerId as PlayerID, player, 'hand'),
        card,
      ]);
      moved.push(card);
    }
    return buildAppliedResult({
      state: working,
      log: [`Returned ${moved.length} greatest-mana-value permanent(s)`],
      lastMovedCards: moved,
    });
  }
  if (step.to === 'library' && /third from the top/i.test(String(step.toRaw || raw))) {
    const chosen = getChosenObjectIds(ctx);
    let working = nextState;
    const moved: any[] = [];
    const targets = ((working.battlefield || []) as any[]).filter((perm) =>
      chosen.length === 0 || chosen.includes(String(perm?.id || '')),
    );
    for (const perm of targets) {
      if (/\bland\b/i.test(typeLineOf(perm?.card || perm))) continue;
      const ownerId = String(perm?.owner || perm?.controller || '') as PlayerID;
      working = {
        ...(working as any),
        battlefield: ((working.battlefield || []) as any[]).filter((entry) => String(entry?.id || '') !== String(perm.id)),
      } as typeof working;
      const player = (working.players || []).find((entry) => String(entry?.id || '') === ownerId) as any;
      const library = readPlayerZoneCards(working, ownerId, player, 'library');
      const card = perm.card || perm;
      library.splice(Math.min(2, library.length), 0, card);
      writePlayerZoneCards(working, ownerId, player, 'library', library);
      moved.push(card);
    }
    return buildAppliedResult({
      state: working,
      log: [`Put ${moved.length} permanent(s) third from the top`],
      lastMovedCards: moved,
    });
  }
  if (step.to === 'hand' && /all enchantments you both own and control/i.test(what)) {
    const controllerId = String(ctx.controllerId || 'p1');
    const moving = ((nextState.battlefield || []) as any[]).filter((perm) => {
      const typeLine = typeLineOf(perm?.card || perm);
      if (!/\benchantment\b/i.test(typeLine)) return false;
      const owner = String(perm?.owner || perm?.controller || '');
      const controller = String(perm?.controller || '');
      if (owner === controllerId && controller === controllerId) return true;
      if (/\baura\b/i.test(typeLine) && owner === controllerId) return true;
      return false;
    });
    const movingIds = new Set(moving.map((perm) => String(perm?.id || '')));
    const nextBattlefield = ((nextState.battlefield || []) as any[]).filter((perm) => !movingIds.has(String(perm?.id || '')));
    const playerId = controllerId as PlayerID;
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === controllerId) as any;
    writePlayerZoneCards(nextState, playerId, player, 'hand', [
      ...readPlayerZoneCards(nextState, playerId, player, 'hand'),
      ...moving.map((perm) => perm.card || perm),
    ]);
    return buildAppliedResult({
      state: { ...(nextState as any), battlefield: nextBattlefield } as typeof nextState,
      log: [`Returned ${moving.length} enchantment(s) to hand`],
      lastMovedCards: moving.map((perm) => perm.card || perm),
    });
  }
  return undefined;
}
