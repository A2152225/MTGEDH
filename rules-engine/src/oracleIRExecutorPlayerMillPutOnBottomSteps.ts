// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: applyPutOnBottomStep, applyMillStep.
// Public entries: applyPutOnBottomStep, applyMillStep.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { OracleIRReplayMutation } from './oracleIRReplayMutations';
import {
  buildPlayerZoneBridgeOptions,
  shuffleArray,
  withDiscardLedgerFlags,
} from './oracleIRExecutorPlayerStepShared';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';
import {
  millCardsForPlayer,
  resolvePlayers,
  resolveUnknownMillUntilAmountForPlayer,
} from './oracleIRExecutorPlayerUtils';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';
import { snapshotObjectAtZone } from './oracleIRSnapshotFactory';
import type { RuntimeObjectSnapshot } from './oracleIRTransitionTypes';

/** "mills half their library, rounded down/up" is half that player's library. */
function halfLibraryMillCount(state: GameState, playerId: PlayerID, amount: unknown): number | null {
  const raw = String((amount as { raw?: string } | null)?.raw || '').toLowerCase().replace(/,/g, '').replace(/\s+/g, ' ').trim();
  const match = raw.match(/^half (?:their|his or her|your) library rounded (up|down)$/);
  if (!match) return null;
  const player = (state.players || []).find((entry) => entry.id === playerId);
  const size = readPlayerZoneCards(state, playerId, player, 'library').length;
  return match[1] === 'up' ? Math.ceil(size / 2) : Math.floor(size / 2);
}

export function applyPutOnBottomStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'put_on_bottom' }>,
  ctx: OracleIRExecutionContext
): PlayerStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped put-on-bottom (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const whatText = step.what.kind === 'raw' ? String(step.what.text || '').trim().toLowerCase() : '';
  let nextState = state;
  const log: string[] = [];

  for (const playerId of players) {
    const player = nextState.players.find(entry => entry.id === playerId) as any;
    if (!player) {
      return {
        applied: false,
        message: `Skipped put-on-bottom (player not found): ${step.raw}`,
        reason: 'failed_to_apply',
      };
    }

    const library = readPlayerZoneCards(nextState, playerId, player, 'library');
    const handIds = new Set(
      readPlayerZoneCards(nextState, playerId, player, 'hand')
        .map((card: any) => String(card?.id || '').trim())
        .filter(Boolean)
    );
    let restCards: any[] = [];
    const restSelector = whatText === 'the rest'
      || whatText === 'the rest of the cards'
      || whatText === 'all cards revealed this way';

    if (restSelector) {
      const pool = [
        ...(Array.isArray(ctx.lastLookedCards) ? ctx.lastLookedCards : []),
        ...(Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : []),
        ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
        ...(Array.isArray(ctx.lastExiledCards) ? ctx.lastExiledCards : []),
      ];
      const poolIds = new Set(pool.map((card: any) => String(card?.id || '').trim()).filter(Boolean));
      if (poolIds.size > 0) {
        restCards = library.filter((card: any) => {
          const cardId = String(card?.id || '').trim();
          return poolIds.has(cardId) && !handIds.has(cardId);
        });
      } else {
        restCards = library.slice(0, Math.max(0, library.length - handIds.size));
      }
    } else {
      return {
        applied: false,
        message: `Skipped put-on-bottom (unsupported object selector): ${step.raw}`,
        reason: 'unsupported_object_selector',
      };
    }

    const restIds = new Set(restCards.map((card: any) => String(card?.id || '').trim()).filter(Boolean));
    const remainingLibrary = library.filter((card: any) => !restIds.has(String(card?.id || '').trim()));
    const orderedRest = step.order === 'random' ? shuffleArray(restCards) : restCards;
    const nextLibrary = [...remainingLibrary, ...orderedRest];
    const updatedPlayers = nextState.players.map(entry => {
      if (entry.id !== playerId) return entry;
      return {
        ...(entry as any),
        library: nextLibrary,
      } as any;
    });
    nextState = { ...nextState, players: updatedPlayers as any };
    const writtenPlayer = (nextState.players || []).find((entry) => entry.id === playerId);
    if (writtenPlayer) writePlayerZoneCards(nextState, playerId, writtenPlayer, 'library', nextLibrary);
    log.push(`${playerId} put ${orderedRest.length} card(s) on the bottom of their library`);
  }

  return {
    applied: true,
    state: nextState,
    log,
  };
}

export function applyMillStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'mill' }>,
  ctx: OracleIRExecutionContext
): PlayerStepHandlerResult {
  let players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0 && (/that player mills/i.test(String(step.raw || '')) || step.who?.kind === 'target_player')) {
    const boundPlayerId = String(
      ctx.targetPlayerId ||
        ctx.selectorContext?.targetPlayerId ||
        ctx.selectorContext?.targetOpponentId ||
        ''
    ).trim() as PlayerID;
    if (boundPlayerId && (state.players || []).some((player: any) => String(player?.id || '').trim() === boundPlayerId)) {
      players = [boundPlayerId];
    }
  }
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped mill (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const millCountByPlayer = new Map<PlayerID, number>();
  for (const playerId of players) {
    const millStep = step as Extract<OracleEffectStep, { kind: 'mill' }>;
    const ctxForPlayer: OracleIRExecutionContext = {
      ...ctx,
      selectorContext: {
        ...(ctx.selectorContext || {}),
        targetPlayerId: playerId,
      },
    };
    const resolvedCount =
      resolveOracleQuantity(state, ctx.controllerId, millStep.amount, ctxForPlayer, {
        whereX: millStep.whereX,
      }) ??
      halfLibraryMillCount(state, playerId, millStep.amount) ??
      resolveUnknownMillUntilAmountForPlayer(state, playerId, step.amount);
    if (resolvedCount === null) {
      return {
        applied: false,
        message: `Skipped mill (unknown amount): ${step.raw}`,
        reason: 'unknown_amount',
        options: { classification: 'ambiguous' },
      };
    }
    millCountByPlayer.set(playerId, resolvedCount);
  }

  let nextState = state;
  const log: string[] = [];
  const lastMilledCards: any[] = [];
  const committedSubjects: RuntimeObjectSnapshot[] = [];
  const replayMutations: OracleIRReplayMutation[] = [];
  const index = ctx.currentStepIndex ?? 0;
  const bridgeOptions = buildPlayerZoneBridgeOptions(ctx, 'mill');
  let ledgerRecordedViaBridge = false;
  for (const playerId of players) {
    const amount = millCountByPlayer.get(playerId) ?? 0;
    const result = millCardsForPlayer(nextState, playerId, amount, bridgeOptions);
    if (result.halted) {
      return withDiscardLedgerFlags({
        applied: true,
        state: nextState,
        log,
      });
    }
    nextState = result.state;
    log.push(...result.log);
    if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;
    const cards = result.milledCards;
    if (!cards.length) continue;
    lastMilledCards.push(...cards);
    for (const card of cards) {
      const destination = bridgeOptions ? card.zone : 'graveyard';
      committedSubjects.push({
        ...snapshotObjectAtZone({
          object: card, zone: bridgeOptions ? 'library' : 'graveyard', ownerId: playerId,
          affectedByStepIndex: index, transitionId: `mill:${index}:${playerId}:${committedSubjects.length}`,
          transitionKind: 'zone-change',
        }),
        outputRole: 'milled', committedDestination: destination,
      });
    }
    const cardIds = cards.map(card => String(card.id ?? '')).filter(Boolean);
    replayMutations.push({ kind: 'mill', playerId, count: cards.length,
      ...(cardIds.length === cards.length ? { cardIds } : {}) });
  }

  const unknownRaw = String((step.amount as any)?.raw || '').toLowerCase();
  const isRevealThisWay =
    step.amount.kind === 'reveal_until_land' ||
    (step.amount.kind === 'unknown' && unknownRaw.includes('reveal a land card'));
  const lastRevealedCardCount = isRevealThisWay
    ? Array.from(millCountByPlayer.values()).reduce((sum, count) => sum + (Number(count) || 0), 0)
    : undefined;

  const flagged = withDiscardLedgerFlags({
    applied: true,
    state: nextState,
    log,
    lastRevealedCardCount,
    ...(lastMilledCards.length > 0 ? { lastMilledCards } : {}),
    ...(replayMutations.length > 0 ? { replayMutations } : {}),
  }, ledgerRecordedViaBridge);
  // Restore lastMilledCards after ledger omit so mill-from-among can still
  // see the cards milled this resolution after a server-bridge mill.
  return {
    ...flagged,
    applied: true as const,
    committedSubjects,
    ...(lastMilledCards.length > 0 ? { lastMilledCards } : {}),
  };
}
