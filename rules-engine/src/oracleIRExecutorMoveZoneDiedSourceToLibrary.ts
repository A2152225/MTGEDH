// Cluster: move_zone "it" -> its owner's library / hand when "it" is the trigger's own source,
// which has already left the battlefield for a graveyard ("When this creature dies, shuffle it into
// its owner's library" / "put it on top of / on the bottom of / fifth from the top of its owner's
// library", "return it to its owner's hand"). CR 400.3: the card goes to its OWNER's zone.
// Also "him"/"her" (The Spot: "put him on the bottom of his owner's library") and "your library" when the
// controller owns the card (Enigma Sphinx: "put it into your library third from the top").
// Public entry symbol: tryApplyMoveZoneDiedSourceItToLibraryOrHand.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { shuffleArray } from './oracleIRExecutorPlayerStepShared';
import { stampCardZoneRemoval } from './oracleIRExecutorZoneOpsBattlefieldEntry';
import { findBoundSourceCardZoneLocation } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { getLibraryPlacement, moveStepShufflesIntoLibrary } from './oracleIRExecutorMoveZoneContextualCardResolvers';
import { buildAppliedResult } from './oracleIRExecutorMoveZoneStepResultBuilders';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';

const ORDINALS: Record<string, number> = {
  second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};

/** "<ordinal> from the top" depth (1-based), or null. */
function nthFromTopDepth(step: Extract<OracleEffectStep, { kind: 'move_zone' }>): number | null {
  const text = `${String((step as any).toRaw || '')} ${String(step.raw || '')}`.toLowerCase();
  const match = text.match(/\b(second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+from\s+the\s+top\b/);
  return match ? ORDINALS[match[1]] ?? null : null;
}

export function sourceItHasOtherBoundCard(ctx: OracleIRExecutionContext, sourceId: string): boolean {
  const ids = [
    ...(Array.isArray((ctx as any).chosenObjectIds) ? (ctx as any).chosenObjectIds : []),
    (ctx as any).targetPermanentId,
    (ctx as any).targetCreatureId,
  ].map((value) => String(value || '').trim()).filter(Boolean);
  if (ids.some((id) => id !== sourceId)) return true;
  if (Array.isArray((ctx as any).lastRevealedCards) && (ctx as any).lastRevealedCards.length > 0) return true;
  return Boolean(String((ctx as any).lastTopLibraryOwnerId || '').trim());
}

export function tryApplyMoveZoneDiedSourceItToLibraryOrHand(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
): MoveZoneStepHandlerResult | undefined {
  if (step.to !== 'library' && step.to !== 'hand') return undefined;
  const whatText = String((step.what as any)?.text || (step.what as any)?.raw || '').trim().toLowerCase();
  if (!/^(?:it|him|her)$/.test(whatText)) return undefined;
  const toRaw = String((step as any).toRaw || '').toLowerCase();
  // The owner's zone, or "your library" / "your hand" when the controller is that owner (checked below).
  const ownerWording = /\b(?:its|their|his|her) owner(?:'s|s'|\u2019s)\b/.test(toRaw);
  if (!ownerWording && !/\byour (?:library|hand)\b/.test(toRaw)) return undefined;
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId || sourceItHasOtherBoundCard(ctx, sourceId)) return undefined;
  // Still on the battlefield: the ordinary battlefield path owns it.
  if (((state.battlefield || []) as any[]).some((perm: any) =>
    String(perm?.id || '').trim() === sourceId || String(perm?.card?.id || '').trim() === sourceId)) {
    return undefined;
  }
  const location = findBoundSourceCardZoneLocation(state, sourceId, undefined, ['graveyard']);
  if (!location || location.zone !== 'graveyard') return undefined;
  if (!ownerWording && String(location.playerId) !== String(ctx.controllerId || '').trim()) return undefined;

  const ownerId = location.playerId as PlayerID;
  const zones = (state as any).zones && typeof (state as any).zones === 'object' ? (state as any).zones : undefined;
  const nextState: any = {
    ...state,
    players: (state.players || []).map((player: any) => ({ ...player })),
    ...(zones ? { zones: { ...zones, ...(zones[ownerId] ? { [ownerId]: { ...zones[ownerId] } } : {}) } } : {}),
  };
  const owner = (nextState.players as any[]).find((player: any) => String(player?.id || '').trim() === ownerId);
  if (!owner) return undefined;
  const graveyard = readPlayerZoneCards(nextState, ownerId, owner, 'graveyard');
  const index = graveyard.findIndex((card: any) => String(card?.id || card?.card?.id || '').trim() === location.cardId);
  if (index < 0) return undefined;
  const [removed] = graveyard.splice(index, 1);
  const card = { ...stampCardZoneRemoval(removed, 'graveyard', index), zone: step.to };
  writePlayerZoneCards(nextState, ownerId, owner, 'graveyard', graveyard);

  let log: string;
  if (step.to === 'hand') {
    writePlayerZoneCards(nextState, ownerId, owner, 'hand', [...readPlayerZoneCards(nextState, ownerId, owner, 'hand'), card]);
    log = `${ownerId} returns ${card.name || card.id} from graveyard to hand`;
  } else {
    const library = readPlayerZoneCards(nextState, ownerId, owner, 'library');
    const depth = nthFromTopDepth(step);
    if (moveStepShufflesIntoLibrary(step)) {
      writePlayerZoneCards(nextState, ownerId, owner, 'library', shuffleArray([...library, card]));
      log = `${ownerId} shuffles ${card.name || card.id} into their library`;
    } else if (depth !== null) {
      library.splice(Math.min(depth - 1, library.length), 0, card);
      writePlayerZoneCards(nextState, ownerId, owner, 'library', library);
      log = `${ownerId} puts ${card.name || card.id} into their library ${depth} from the top`;
    } else {
      const placement = getLibraryPlacement(step);
      if (placement !== 'top' && placement !== 'bottom') return undefined;
      writePlayerZoneCards(nextState, ownerId, owner, 'library', placement === 'top' ? [card, ...library] : [...library, card]);
      log = `${ownerId} puts ${card.name || card.id} on the ${placement} of their library`;
    }
  }

  const applied: any = buildAppliedResult({
    state: nextState as GameState,
    log: [log],
    movedCards: [card],
    fromZone: 'graveyard',
    toZone: step.to,
  }, ctx);
  if (step.to !== 'library' || !Array.isArray(applied?.replayMutations) || applied.replayMutations.length === 0) return applied;
  // Save the resulting order after the move so a replay reproduces the shuffle or placement.
  const shuffledLibraryIds = readPlayerZoneCards(nextState, ownerId, owner, 'library')
    .map((entry: any) => String(entry?.id || '').trim()).filter(Boolean);
  return { ...applied, replayMutations: [...applied.replayMutations, { kind: 'shuffleLibrary', playerId: ownerId, shuffledLibraryIds }] };
}
