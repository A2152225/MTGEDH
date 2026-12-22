// Origin parent: oracleIRExecutorMoveZoneEarlyGuardSteps.ts
// Cluster: "put it / that card onto the battlefield" after a library search
// (Transmute Artifact, Eldritch Evolution).
// Public entry: tryApplySearchedCardPronounPut.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { MoveZoneStepHandlerResult } from './oracleIRExecutorMoveZoneStepTypes';
import { resolveAntecedentMovedCards } from './oracleIRLedgerCardAccess';
import { findBoundCardZoneLocation } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { moveTargetedCardFromHand } from './oracleIRExecutorZoneOpsHandExileTargetedMovers';

function pronounPutDestination(raw: string): 'battlefield' | 'graveyard' | null {
  const text = raw.trim().toLowerCase();
  if (text === 'put it onto the battlefield' || text === 'put that card onto the battlefield') return 'battlefield';
  if (text === "put it into its owner's graveyard" || text === 'put it into its owner’s graveyard') return 'graveyard';
  return null;
}

export function tryApplySearchedCardPronounPut(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'move_zone' }>,
  ctx: OracleIRExecutionContext,
): MoveZoneStepHandlerResult | null {
  const destination = pronounPutDestination(String(step.raw || ''));
  if (!destination || step.to !== destination) return null;

  const sacrificedIds = new Set(
    (Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : [])
      .map((entry: any) => String(entry?.id || '').trim())
      .filter(Boolean),
  );
  const found = (resolveAntecedentMovedCards(ctx) as { id?: string }[]).find(
    (card) => !sacrificedIds.has(String(card?.id || '').trim()),
  );
  const cardId = String(found?.id || '').trim();
  if (!cardId) {
    return {
      applied: true,
      state,
      log: ['No searched card to put'],
    };
  }

  const controllerId = String(ctx.controllerId || '').trim() as PlayerID;
  const location = findBoundCardZoneLocation(state, cardId, controllerId || undefined);
  // A revealed/looked-at card still in the library ("An opponent chooses a creature card from among
  // them. Put that card onto the battlefield" - Animal Magnetism) is not a searched card: let the
  // chosen-object / reveal-top handlers move it.
  if (location && (location.zone === 'library' || location.zone === 'graveyard' || location.zone === 'exile')) return null;
  if (!location || location.zone !== 'hand') {
    return {
      applied: true,
      state,
      log: ['No searched card in hand to put'],
    };
  }

  const moved = moveTargetedCardFromHand(
    state,
    location.playerId,
    cardId,
    'any',
    destination,
    destination === 'battlefield' ? controllerId || location.playerId : undefined,
  );
  if (moved.kind !== 'applied') return null;
  return {
    applied: true,
    state: moved.state,
    log: [...moved.log],
    ...(moved.movedPermanentIds?.length ? { movedBattlefieldPermanentIds: moved.movedPermanentIds } : {}),
  };
}
