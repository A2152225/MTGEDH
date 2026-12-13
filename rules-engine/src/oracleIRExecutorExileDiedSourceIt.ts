// "When this creature dies, exile it if ..." (Bogardan Phoenix): "it" is the trigger's own source, now a
// card in its owner's graveyard (CR 400.7, 603.10a). Without this, the battlefield exile path bound "it"
// to some other permanent. Only when nothing else is bound for "it" and the source has left play.
// Origin parent: oracleIRExecutorMainLoopLateSteps.ts ('exile' case, before applyExileStep).
// Public entry symbols: tryApplyExileDiedSourceIt, exileSourceAndTopLibraryCardsFaceDown.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { BattlefieldStepHandlerResult } from './oracleIRExecutorBattlefieldStepTypes';
import { readPlayerZoneCards, writePlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { stampCardZoneRemoval } from './oracleIRExecutorZoneOpsBattlefieldEntry';
import { findBoundSourceCardZoneLocation } from './oracleIRExecutorMoveZoneReferenceResolvers';
import { sourceItHasOtherBoundCard } from './oracleIRExecutorMoveZoneDiedSourceToLibrary';
import { exileSourceWithCounter } from './oracleIRExecutorSpecialTargetOps';

export function tryApplyExileDiedSourceIt(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile' }>,
  ctx: OracleIRExecutionContext,
): BattlefieldStepHandlerResult | undefined {
  const targetText = String((step.target as any)?.text || '').trim().toLowerCase();
  if (!/^(?:it|him|her)$/.test(targetText)) return undefined;
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId || sourceItHasOtherBoundCard(ctx, sourceId)) return undefined;
  if (((state.battlefield || []) as any[]).some((perm: any) =>
    String(perm?.id || '').trim() === sourceId || String(perm?.card?.id || '').trim() === sourceId)) {
    return undefined;
  }
  const location = findBoundSourceCardZoneLocation(state, sourceId, undefined, ['graveyard']);
  if (!location || location.zone !== 'graveyard') return undefined;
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
  const card = { ...stampCardZoneRemoval(removed, 'graveyard', index), zone: 'exile' };
  writePlayerZoneCards(nextState, ownerId, owner, 'graveyard', graveyard);
  writePlayerZoneCards(nextState, ownerId, owner, 'exile', [...readPlayerZoneCards(nextState, ownerId, owner, 'exile'), card]);
  return {
    applied: true,
    state: nextState as GameState,
    log: [ownerId + ' exiles ' + String(card.name || card.id) + ' from graveyard'],
    lastMovedCards: [card],
    lastExiledCards: [card],
    lastExiledCardCount: 1,
  } as BattlefieldStepHandlerResult;
}

/**
 * "Exile it and the top six cards of your library in a face-down pile" (Triumph of Saint Katherine, from
 * the graveyard after it died) and "... the top card ...": the pile is the source plus the TOP cards, and
 * all of it is bound as the moved cards so "that pile" can follow ("shuffle that pile and put it back").
 */
export function exileSourceAndTopLibraryCardsFaceDown(
  state: GameState,
  ctx: OracleIRExecutionContext,
  count: number,
): BattlefieldStepHandlerResult {
  const died = tryApplyExileDiedSourceIt(state, { kind: 'exile', target: { kind: 'raw', text: 'it' }, raw: 'exile it' } as any, ctx);
  const sourceResult: any = died && died.applied ? died : exileSourceWithCounter(state, ctx, 'face_down');
  let workingState: any = sourceResult.state;
  const controllerId = String(ctx.controllerId || '').trim() as PlayerID;
  const zones = workingState.zones && typeof workingState.zones === 'object' ? workingState.zones : undefined;
  workingState = {
    ...workingState,
    players: (workingState.players || []).map((player: any) => ({ ...player })),
    ...(zones ? { zones: { ...zones, ...(zones[controllerId] ? { [controllerId]: { ...zones[controllerId] } } : {}) } } : {}),
  };
  const player = (workingState.players as any[]).find((entry: any) => String(entry?.id || '').trim() === controllerId);
  const top: any[] = [];
  if (player) {
    const library = readPlayerZoneCards(workingState, controllerId, player, 'library');
    top.push(...library.splice(0, Math.max(0, count)).map((card: any, index: number) => ({
      ...stampCardZoneRemoval(card, 'library', index), zone: 'exile', faceDown: true,
    })));
    writePlayerZoneCards(workingState, controllerId, player, 'library', library);
    writePlayerZoneCards(workingState, controllerId, player, 'exile', [...readPlayerZoneCards(workingState, controllerId, player, 'exile'), ...top]);
  }
  const sourceCards = (Array.isArray(sourceResult.lastMovedCards) ? sourceResult.lastMovedCards : []).map((card: any) => ({ ...card, faceDown: true }));
  if (sourceCards.length > 0) {
    const ids = new Set(sourceCards.map((card: any) => String(card?.id || '')));
    for (const owner of workingState.players as any[]) {
      const exile = readPlayerZoneCards(workingState, owner.id, owner, 'exile');
      if (exile.some((card: any) => ids.has(String(card?.id || '')))) {
        writePlayerZoneCards(workingState, owner.id, owner, 'exile', exile.map((card: any) => (ids.has(String(card?.id || '')) ? { ...card, faceDown: true } : card)));
      }
    }
  }
  const pile = [...sourceCards, ...top];
  return {
    applied: true,
    state: workingState as GameState,
    log: [...(Array.isArray(sourceResult.log) ? sourceResult.log : []), 'Exiled the top ' + top.length + ' library card(s) face down'],
    ...(pile.length > 0 ? { lastMovedCards: pile, lastExiledCards: pile, lastExiledCardCount: pile.length } : {}),
  } as BattlefieldStepHandlerResult;
}
