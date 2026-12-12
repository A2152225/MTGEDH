/**
 * oracleIRExecutorOpponentChoosesTwoOfSearched.ts
 *
 * Origin parent: oracleIRExecutorPlayerSearchLibraryStep.ts
 * Cluster: Gifts-style "up to N, an opponent chooses two, the rest go elsewhere"
 * (Ecological Appreciation, Gifts Ungiven, Threats Undetected, and the same sentence).
 * Public entry: tryApplyOpponentChoosesTwoOfSearched, collectOpponentChoosesTwoMatches.
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getCardManaValue } from './oracleIRExecutorPlayerExileUntilAmount';
import { getNormalizedChosenIds, shuffleArray } from './oracleIRExecutorPlayerStepShared';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';
import { readPlayerZoneCards, resolvePlayers, writePlayerZoneCards } from './oracleIRExecutorPlayerUtils';
import {
  addBattlefieldPermanentsToState,
  appendCreatedBattlefieldPermanents,
  createBattlefieldPermanentsFromCards,
  emptyCreatedBattlefieldPermanents,
} from './oracleIRExecutorZoneOps';

type ZoneName = 'library' | 'graveyard' | 'hand' | 'battlefield';

type OpponentChoosesTwo = {
  zones: readonly ('library' | 'graveyard')[];
  maxResults: number;
  chosenTo: ZoneName;
  restTo: ZoneName;
  restEntersTapped: boolean;
  shuffleLibrary: boolean;
};

function planOf(step: OracleEffectStep): OpponentChoosesTwo | null {
  const plan = (step as { opponentChoosesTwo?: OpponentChoosesTwo }).opponentChoosesTwo;
  if (!plan || !Array.isArray(plan.zones) || !plan.chosenTo || !plan.restTo) return null;
  return plan;
}

function cardId(card: any): string {
  return String(card?.id || card?.cardId || '').trim();
}

function typeLine(card: any): string {
  return String(card?.type_line || card?.card?.type_line || '').toLowerCase();
}

function cardMatchesFilter(card: any, filter: string, ctx: OracleIRExecutionContext): boolean {
  const text = filter.toLowerCase();
  const line = typeLine(card);
  if (/\bcreature\b/.test(text) && !/\bcreature\b/.test(line)) return false;
  if (/\bland cards?\b/.test(text) && !/\bland\b/.test(line)) return false;
  if (/\bnonland\b/.test(text) && /\bland\b/.test(line)) return false;
  if (/mana value x or less/.test(text)) {
    const cap = Number(ctx.xValue);
    const value = getCardManaValue(card);
    if (value == null || value > (Number.isFinite(cap) ? cap : 0)) return false;
  } else {
    const numbered = text.match(/mana value (\d+) or less/);
    if (numbered) {
      const value = getCardManaValue(card);
      if (value == null || value > Number(numbered[1])) return false;
    }
  }
  return true;
}

function diverse(cards: readonly any[], max: number, filter: string): any[] {
  const wantNames = /different names/.test(filter.toLowerCase());
  const wantPowers = /different powers/.test(filter.toLowerCase());
  const names = new Set<string>();
  const powers = new Set<string>();
  const chosen: any[] = [];
  for (const card of cards) {
    if (chosen.length >= max) break;
    const name = String(card?.name || card?.card?.name || '').trim().toLowerCase();
    const power = String(card?.power ?? card?.card?.power ?? '').trim();
    if (wantNames && name && names.has(name)) continue;
    if (wantPowers && powers.has(power)) continue;
    if (wantNames && name) names.add(name);
    if (wantPowers) powers.add(power);
    chosen.push(card);
  }
  return chosen;
}

export function collectOpponentChoosesTwoMatches(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'search_library' }>,
  ctx: OracleIRExecutionContext,
): any[] {
  const plan = planOf(step);
  if (!plan) return [];
  const players = resolvePlayers(state, step.who, ctx);
  const playerId = players[0];
  if (!playerId) return [];
  const player = state.players.find((entry) => entry.id === playerId) as any;
  if (!player) return [];
  const filter = step.criteria.kind === 'raw' ? step.criteria.text : '';
  const cards: any[] = [];
  for (const zone of plan.zones) {
    cards.push(...readPlayerZoneCards(state, playerId, player, zone));
  }
  return cards.filter((card) => cardId(card) && cardMatchesFilter(card, filter, ctx));
}

function removeCard(state: GameState, playerId: PlayerID, id: string): { state: GameState; card: any } | null {
  const player = state.players.find((entry) => entry.id === playerId) as any;
  if (!player) return null;
  for (const zone of ['library', 'graveyard', 'hand', 'exile'] as const) {
    const cards = readPlayerZoneCards(state, playerId, player, zone);
    const index = cards.findIndex((card) => cardId(card) === id);
    if (index < 0) continue;
    const card = cards[index];
    writePlayerZoneCards(state, playerId, player, zone, cards.filter((_, entry) => entry !== index));
    return { state, card };
  }
  return null;
}

function pushCard(state: GameState, playerId: PlayerID, zone: 'library' | 'graveyard' | 'hand', card: any): void {
  const player = state.players.find((entry) => entry.id === playerId) as any;
  const cards = readPlayerZoneCards(state, playerId, player, zone);
  writePlayerZoneCards(state, playerId, player, zone, [...cards, { ...card, zone }]);
}

function putOnBattlefield(
  state: GameState,
  playerId: PlayerID,
  card: any,
  sourceZone: string,
  entersTapped: boolean,
): GameState {
  const created = emptyCreatedBattlefieldPermanents();
  appendCreatedBattlefieldPermanents(
    created,
    createBattlefieldPermanentsFromCards(
      [{ ...card, ownerId: playerId, owner: playerId }],
      playerId,
      playerId,
      entersTapped,
      false,
      undefined,
      false,
      sourceZone,
    ),
  );
  return addBattlefieldPermanentsToState(state, created);
}

export function tryApplyOpponentChoosesTwoOfSearched(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'search_library' }>,
  ctx: OracleIRExecutionContext,
): PlayerStepHandlerResult | null {
  const plan = planOf(step);
  if (!plan) return null;
  const players = resolvePlayers(state, step.who, ctx);
  const playerId = players[0];
  if (!playerId) {
    return {
      applied: false,
      message: `Skipped library search (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }
  const filter = step.criteria.kind === 'raw' ? step.criteria.text : '';
  const maxResults = Math.max(1, Number(plan.maxResults) || 4);
  const matches = collectOpponentChoosesTwoMatches(state, step, ctx);
  const awaitingOpponent = (step as { giftsAwaitingOpponent?: boolean }).giftsAwaitingOpponent === true;
  const foundIds = ((step as { giftsFoundIds?: readonly string[] }).giftsFoundIds || [])
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  const chosenIds = getNormalizedChosenIds(ctx);

  if (!awaitingOpponent && chosenIds.length === 0 && matches.length > 0 && ctx.interactivePlayerChoices === true) {
    return {
      applied: false,
      message: `Skipped library search (requires card choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const byId = new Map(matches.map((card) => [cardId(card), card] as const));
  let found: any[];
  if (awaitingOpponent) {
    found = foundIds.map((id) => byId.get(id)).filter(Boolean) as any[];
  } else if (chosenIds.length > 0) {
    found = diverse(chosenIds.map((id) => byId.get(id)).filter(Boolean) as any[], maxResults, filter);
  } else {
    found = diverse(matches, maxResults, filter);
  }

  if (
    !awaitingOpponent
    && found.length > 2
    && ctx.interactivePlayerChoices === true
  ) {
    (step as { giftsAwaitingOpponent?: boolean }).giftsAwaitingOpponent = true;
    (step as { giftsFoundIds?: string[] }).giftsFoundIds = found.map(cardId);
    return {
      applied: false,
      message: `Skipped library search (opponent chooses two): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  const opponentIds = awaitingOpponent
    ? chosenIds.filter((id) => found.some((card) => cardId(card) === id)).slice(0, 2)
    : found.slice(0, Math.min(2, found.length)).map(cardId);
  const opponentSet = new Set(opponentIds);
  const rest = found.filter((card) => !opponentSet.has(cardId(card)));
  const chosenCards = found.filter((card) => opponentSet.has(cardId(card)));

  let next = state;
  const moved: any[] = [];
  const place = (cards: readonly any[], destination: ZoneName, entersTapped: boolean) => {
    for (const card of cards) {
      const id = cardId(card);
      const removed = removeCard(next, playerId, id);
      if (!removed) continue;
      next = removed.state;
      if (destination === 'battlefield') {
        next = putOnBattlefield(next, playerId, removed.card, 'library', entersTapped);
      } else if (destination === 'library') {
        pushCard(next, playerId, 'library', removed.card);
      } else {
        pushCard(next, playerId, destination, removed.card);
      }
      moved.push(removed.card);
    }
  };

  place(chosenCards, plan.chosenTo, false);
  place(rest, plan.restTo, plan.restEntersTapped);

  if (plan.shuffleLibrary || plan.zones.includes('library')) {
    const player = next.players.find((entry) => entry.id === playerId) as any;
    const library = readPlayerZoneCards(next, playerId, player, 'library');
    if (library.length > 1) writePlayerZoneCards(next, playerId, player, 'library', shuffleArray(library));
  }

  return {
    applied: true,
    state: next,
    log: [
      found.length === 0
        ? 'No cards matched the search'
        : `Opponent chose ${chosenCards.length} card(s); the rest went to ${plan.restTo}`,
    ],
    ...(moved.length > 0 ? { lastMovedCards: moved } : {}),
  };
}
