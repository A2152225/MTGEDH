/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopLibraryTurnControlSteps.ts
 * Cluster: search graveyard, hand, and/or library for a named or typed card and put it onto the battlefield.
 * Public: applySearchNamedCardFromZonesStep
 * Leaf must not import oracleIRExecutorMainLoop.ts.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolvePlayers, readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerUtils';
import { buildMoveZoneReplayMutations } from './oracleIRReplayMutations';
import {
  addBattlefieldPermanentsToState,
  createBattlefieldPermanentsFromCards,
} from './oracleIRExecutorZoneOpsBattlefieldEntry';

function cardNameOf(card: any): string {
  return String(card?.name || card?.card?.name || '').trim().toLowerCase();
}

function cardTypeLineOf(card: any): string {
  return String(card?.type_line || card?.card?.type_line || '').trim().toLowerCase();
}

function findMatch(cards: readonly any[], name: string, cardType: string): any | undefined {
  return cards.find((card) => {
    if (name && cardNameOf(card) !== name) return false;
    if (cardType && !cardTypeLineOf(card).includes(cardType)) return false;
    return Boolean(name || cardType);
  });
}

export function applySearchNamedCardFromZonesStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'search_named_card_from_zones' }>,
  ctx: OracleIRExecutionContext,
): {
  applied: boolean;
  state?: GameState;
  log?: string[];
  message?: string;
  lastMovedCards?: any[];
  lastMovedBattlefieldPermanentIds?: string[];
  replayMutations?: ReturnType<typeof buildMoveZoneReplayMutations>;
  searchedLibrary?: boolean;
  reason?: 'failed_to_apply' | 'unsupported_player_selector';
} {
  const players = resolvePlayers(state, step.who, ctx);
  const playerId = players[0];
  const player = (state.players || []).find((entry) => entry.id === playerId) as any;
  if (!playerId || !player) {
    return { applied: false, message: `Skipped named-zone search (player not found): ${step.raw}`, reason: 'unsupported_player_selector' };
  }

  const wantedName = String(step.cardName || '').trim().toLowerCase();
  const wantedType = String(step.cardType || '').trim().toLowerCase();
  if (!wantedName && !wantedType) {
    return { applied: false, message: `Skipped named-zone search (missing card name or type): ${step.raw}`, reason: 'failed_to_apply' };
  }

  const zones = step.zones?.length ? step.zones : (['graveyard', 'hand', 'library'] as const);
  let foundZone: 'graveyard' | 'hand' | 'library' | null = null;
  let found: any;
  for (const zone of zones) {
    const cards = readPlayerZoneCards(state, playerId as PlayerID, player, zone);
    const match = findMatch(cards, wantedName, wantedType);
    if (match) {
      foundZone = zone;
      found = match;
      break;
    }
  }
  const label = step.cardName || step.cardType || 'a card';
  if (!found || !foundZone) {
    return {
      applied: true,
      state,
      log: [`${playerId} searches and does not find ${label}`],
      searchedLibrary: zones.includes('library'),
    };
  }

  const remaining = readPlayerZoneCards(state, playerId as PlayerID, player, foundZone)
    .filter((card: any) => String(card?.id || '').trim() !== String(found?.id || '').trim());
  let nextState = { ...(state as any) } as GameState;
  const nextPlayer = ((nextState as any).players || []).find((entry: any) => entry.id === playerId) || player;
  writePlayerZoneCards(nextState, playerId as PlayerID, nextPlayer, foundZone, remaining);
  const moved = { ...found, zone: foundZone, ownerId: playerId, owner: playerId };
  const entered = createBattlefieldPermanentsFromCards(
    [moved],
    playerId as PlayerID,
    playerId as PlayerID,
    false,
    false,
    undefined,
    false,
    foundZone,
  );
  nextState = addBattlefieldPermanentsToState(nextState, entered);
  const permanentIds = entered.map((permanent) => String(permanent?.id || '').trim()).filter(Boolean);
  return {
    applied: true,
    state: nextState,
    log: [`${playerId} puts ${label} onto the battlefield from ${foundZone}`],
    lastMovedCards: [moved],
    lastMovedBattlefieldPermanentIds: permanentIds,
    replayMutations: buildMoveZoneReplayMutations({
      fromZone: foundZone,
      toZone: 'battlefield',
      movedCards: [moved],
      movedPermanentIds: permanentIds,
      state: nextState,
      ctx,
    }),
    searchedLibrary: foundZone === 'library',
  };
}
