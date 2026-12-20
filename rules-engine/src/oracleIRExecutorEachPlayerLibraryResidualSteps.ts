/**
 * Origin parent: rules-engine/src/oracleIRExecutorMainLoopChoiceKeywordLookSteps.ts
 * Cluster: leftover each-player library residuals — Clear the Land reveal/put/exile,
 *   Doomsday Excruciator exile-all-but-bottom-six, and Pyxis face-up of linked exile.
 * Public: tryApplyClearTheLandRevealStep, tryApplyDoomsdayExcruciatorExileStep,
 *   tryApplyPyxisLinkedExileFaceUpStep
 */

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { findCardsExiledWithSource, moveTopCardFromLibrary } from './oracleIRExecutorZoneOps';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { resolvePlayers } from './oracleIRExecutorPlayerUtils';

function isLandCard(card: any): boolean {
  return /\bland\b/i.test(String(card?.type_line || card?.card?.type_line || ''));
}

export function tryApplyClearTheLandRevealStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'reveal_top' }>,
  ctx: OracleIRExecutionContext,
): { applied: true; state: GameState; log: readonly string[]; lastMovedCards?: readonly any[]; lastRevealedCards?: readonly any[] } | undefined {
  if (!/^each player reveals the top five cards of their library, puts all land cards revealed this way onto the battlefield tapped, and exiles the rest$/i.test(String(step.raw || '').replace(/[.]+$/g, '').trim())) {
    return undefined;
  }
  const players = resolvePlayers(state, { kind: 'each_player' }, ctx);
  let nextState = state;
  const log: string[] = [];
  const moved: any[] = [];
  const revealed: any[] = [];
  for (const playerId of players) {
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const top = readPlayerZoneCards(nextState, playerId, player, 'library').slice(0, 5);
    revealed.push(...top.map((card) => ({ ...card, ownerId: playerId, owner: playerId })));
    for (let index = 0; index < top.length; index += 1) {
      const currentPlayer = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
      const currentTop = readPlayerZoneCards(nextState, playerId, currentPlayer, 'library')[0];
      if (!currentTop) break;
      const destination = isLandCard(currentTop) ? 'battlefield' : 'exile';
      const result = moveTopCardFromLibrary(
        nextState,
        playerId,
        destination,
        playerId,
        destination === 'battlefield',
      );
      if (result.kind !== 'applied') continue;
      nextState = result.state;
      log.push(...result.log);
      moved.push(...result.movedCards);
    }
  }
  return {
    applied: true,
    state: nextState,
    log: log.length > 0 ? log : ['Clear the Land resolved'],
    lastMovedCards: moved,
    lastRevealedCards: revealed,
  };
}

export function tryApplyDoomsdayExcruciatorExileStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile' }>,
  ctx: OracleIRExecutionContext,
): { applied: true; state: GameState; log: readonly string[]; lastExiledCards?: readonly any[]; lastExiledCardCount?: number; lastMovedCards?: readonly any[] } | undefined {
  const target = String((step.target as { text?: unknown })?.text || '').trim();
  if (!/^all but the bottom six cards of their library$/i.test(target)
    && !/^each player exiles all but the bottom six cards of their library face down$/i.test(String(step.raw || '').replace(/[.]+$/g, '').trim())) {
    return undefined;
  }
  const players = resolvePlayers(state, { kind: 'each_player' }, ctx);
  let nextState = state;
  const log: string[] = [];
  const exiled: any[] = [];
  for (const playerId of players) {
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === playerId) as any;
    const library = readPlayerZoneCards(nextState, playerId, player, 'library');
    const exileCount = Math.max(0, library.length - 6);
    for (let index = 0; index < exileCount; index += 1) {
      const result = moveTopCardFromLibrary(nextState, playerId, 'exile', undefined, undefined, true);
      if (result.kind !== 'applied') break;
      nextState = result.state;
      log.push(...result.log);
      exiled.push(...result.movedCards);
    }
  }
  return {
    applied: true,
    state: nextState,
    log: log.length > 0 ? log : ['Each player exiled all but the bottom six cards of their library'],
    lastExiledCards: exiled,
    lastExiledCardCount: exiled.length,
    lastMovedCards: exiled,
  };
}

export function tryApplyPyxisLinkedExileFaceUpStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'turn_face_up' }>,
  ctx: OracleIRExecutionContext,
): { applied: true; state: GameState; log: readonly string[] } | undefined {
  const target = String((step.target as { text?: unknown })?.text || '').trim();
  if (!/^all cards they own exiled with this artifact$/i.test(target)) return undefined;
  const sourceId = String(ctx.sourceId || '').trim();
  const matches = findCardsExiledWithSource(state, sourceId, { cardType: 'any' });
  let nextState = state;
  let turned = 0;
  for (const match of matches) {
    const player = (nextState.players || []).find((entry) => String(entry?.id || '') === match.playerId) as any;
    const exile = readPlayerZoneCards(nextState, match.playerId, player, 'exile').map((card) => {
      if (String(card?.id || '').trim() !== match.cardId) return card;
      turned += 1;
      return { ...card, faceDown: false, faceUp: true };
    });
    writePlayerZoneCards(nextState, match.playerId, player, 'exile', exile);
  }
  return {
    applied: true,
    state: nextState,
    log: [`Turned ${turned} linked exiled card(s) face up`],
  };
}
