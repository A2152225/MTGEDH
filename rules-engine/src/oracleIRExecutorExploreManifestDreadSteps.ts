// Origin parent: oracleIRExecutorPlayerExploreLifeDrawSteps.ts
// Explore decisions and explore / manifest dread steps.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolveBoundSelfOrSourceCreatureTargetId } from './oracleIRExecutorBoundSelfCreatureTarget';
import { resolveCreatureTargetIds } from './oracleIRExecutorCreatureStepUtils';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';
import {
  getCardTypeLineLower,
  resolvePlayers,
  stampCardsPutIntoGraveyardThisTurn,
} from './oracleIRExecutorPlayerUtils';
import {
  addBattlefieldPermanentsToState,
  createBattlefieldPermanentsFromCards,
  stampCardZoneRemoval,
} from './oracleIRExecutorZoneOps';

export function buildExploreDecisionFromStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'explore' }>,
  ctx: OracleIRExecutionContext,
): {
  readonly playerId: PlayerID;
  readonly permanentId: string;
  readonly permanentName: string;
  readonly revealedCard: {
    readonly id: string;
    readonly name: string;
    readonly type_line?: string;
    readonly imageUrl?: string;
    readonly cmc?: number;
  };
  readonly isLand: boolean;
} | null {
  let targetId = resolveBoundSelfOrSourceCreatureTargetId(state, step.target, ctx);
  if (!targetId) {
    const targetIds = resolveCreatureTargetIds(state, step.target, ctx);
    targetId = targetIds[0];
  }
  if (!targetId) return null;

  const target = (state.battlefield || []).find(
    (perm: any) => String(perm?.id || '').trim() === targetId
  ) as any;
  if (!target) return null;

  const controllerId = String(target?.controller || ctx.controllerId || '').trim() as PlayerID;
  const player = state.players.find((entry: any) => String(entry?.id || '').trim() === controllerId) as any;
  if (!player) return null;

  const library = Array.isArray(player.library) ? player.library : [];
  if (library.length <= 0) return null;

  const topCard = library[0];
  const isLand = getCardTypeLineLower(topCard).includes('land');

  return {
    playerId: controllerId,
    permanentId: targetId,
    permanentName: String(target?.card?.name || target?.name || targetId || 'Creature'),
    revealedCard: {
      id: String(topCard?.id || topCard?.card?.id || 'revealed-card'),
      name: String(topCard?.name || topCard?.card?.name || 'Unknown'),
      type_line: String(topCard?.type_line || topCard?.card?.type_line || ''),
      imageUrl: topCard?.imageUrl || topCard?.image_uris?.normal || topCard?.card?.image_uris?.normal,
      cmc: Number(topCard?.cmc ?? topCard?.card?.cmc ?? 0) || 0,
    },
    isLand,
  };
}

export function applyExploreStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'explore' }>,
  ctx: OracleIRExecutionContext
): PlayerStepHandlerResult {
  let targetIds = resolveCreatureTargetIds(state, step.target, ctx);
  if (targetIds.length === 0) {
    const singleTargetId = resolveBoundSelfOrSourceCreatureTargetId(state, step.target, ctx);
    if (singleTargetId) targetIds = [singleTargetId];
  }
  if (targetIds.length === 0) {
    return {
      applied: false,
      message: `Skipped explore (requires deterministic target): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'ambiguous' },
    };
  }

  const remainingPermanentIds = targetIds.length > 1 ? targetIds.slice(1) : [];
  const targetId = targetIds[0];

  const battlefield = [...((state.battlefield || []) as any[])];
  const targetIndex = battlefield.findIndex((perm: any) => String(perm?.id || '').trim() === targetId);
  if (targetIndex < 0) {
    return {
      applied: false,
      message: `Skipped explore (target not on battlefield): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const target = battlefield[targetIndex] as any;
  const controllerId = String(target?.controller || ctx.controllerId || '').trim();
  const player = state.players.find((p: any) => String(p?.id || '').trim() === controllerId) as any;
  if (!player) {
    return {
      applied: false,
      message: `Skipped explore (controller not found): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const library = Array.isArray(player.library) ? [...player.library] : [];
  const hand = Array.isArray(player.hand) ? [...player.hand] : [];
  if (library.length <= 0) {
    return {
      applied: true,
      state,
      log: [`${targetId} explored, but ${controllerId} had no cards to reveal`],
    };
  }

  const topCard = library[0];
  const typeLine = getCardTypeLineLower(topCard);
  const nextPlayers = state.players.map((p: any) => ({ ...p }));
  const playerIndex = nextPlayers.findIndex((p: any) => String(p?.id || '').trim() === controllerId);
  if (playerIndex < 0) {
    return {
      applied: false,
      message: `Skipped explore (controller not found): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const log: string[] = [`${targetId} explored and revealed ${String(topCard?.name || 'a card')}`];
  if (typeLine.includes('land') && remainingPermanentIds.length === 0) {
    library.shift();
    hand.push(topCard);
    nextPlayers[playerIndex] = {
      ...nextPlayers[playerIndex],
      library,
      hand,
    };
    return {
      applied: true,
      state: { ...(state as any), players: nextPlayers as any } as GameState,
      log: [...log, `${controllerId} put the revealed land into their hand`],
    };
  }

  // Keeping the revealed nonland card on top is the no-op branch of the choice, so it is the safe
  // default when the caller asked for deterministic resolution instead of a prompt - matching how
  // scry, surveil and look_select_top treat interactivePlayerChoices === false.
  const exploreToGraveyard =
    ctx.selectorContext?.exploreToGraveyard ?? (ctx.interactivePlayerChoices === false ? false : undefined);
  if (typeof exploreToGraveyard !== 'boolean') {
    return {
      applied: false,
      message: `Skipped explore (requires player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: {
        classification: 'player_choice',
        metadata: {
          permanentId: targetId,
          revealedCardId: String(topCard?.id || topCard?.card?.id || ''),
          isLand: typeLine.includes('land'),
          ...(remainingPermanentIds.length > 0 ? { remainingPermanentIds } : {}),
        },
      },
    };
  }

  const counters = { ...((target?.counters || {}) as Record<string, number>) };
  const currentCount = Number(counters['+1/+1'] ?? 0);
  counters['+1/+1'] = (Number.isFinite(currentCount) ? currentCount : 0) + 1;
  battlefield[targetIndex] = {
    ...target,
    counters,
  };

  const graveyard = Array.isArray(player.graveyard) ? [...player.graveyard] : [];
  if (exploreToGraveyard) {
    library.shift();
    graveyard.push({ ...topCard, zone: 'graveyard', faceDown: false });
  }

  nextPlayers[playerIndex] = {
    ...nextPlayers[playerIndex],
    library,
    graveyard,
  };

  return {
    applied: true,
    state: { ...(state as any), players: nextPlayers as any, battlefield } as GameState,
    log: [
      ...log,
      exploreToGraveyard
        ? `Added 1 +1/+1 counter to ${targetId} and milled the revealed card`
        : `Added 1 +1/+1 counter to ${targetId} and left the revealed card on top`,
    ],
  };
}

export function applyManifestDreadStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'manifest_dread' }>,
  ctx: OracleIRExecutionContext
): PlayerStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped manifest dread (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  let nextState = state;
  const log: string[] = [];
  const movedCards: any[] = [];
  const movedPermanentIds: string[] = [];

  for (const playerId of players) {
    const player = nextState.players.find((p: any) => String(p?.id || '').trim() === String(playerId || '').trim()) as any;
    if (!player) {
      return {
        applied: false,
        message: `Skipped manifest dread (player not found): ${step.raw}`,
        reason: 'failed_to_apply',
        options: { classification: 'invalid_input', persist: false },
      };
    }

    const library = Array.isArray(player.library) ? [...player.library] : [];
    if (library.length <= 0) {
      log.push(`${playerId} manifested dread, but had no cards in library`);
      continue;
    }

    const looked = library.slice(0, 2);
    const manifestedCard = stampCardZoneRemoval(looked[0], 'library', 0);
    const rest = looked.slice(1);
    const keptLibrary = library.slice(looked.length);
    const graveyard = Array.isArray(player.graveyard) ? [...player.graveyard] : [];
    const newPermanent = createBattlefieldPermanentsFromCards(
      [manifestedCard],
      playerId,
      playerId,
      false, true, undefined, false, 'library'
    );
    const updatedPlayers = nextState.players.map((p: any) =>
      String(p?.id || '').trim() === String(playerId || '').trim()
        ? ({
            ...p,
            library: keptLibrary,
            graveyard: [...graveyard, ...stampCardsPutIntoGraveyardThisTurn(nextState, rest)],
          } as any)
        : p
    );
    nextState = addBattlefieldPermanentsToState(
      { ...(nextState as any), players: updatedPlayers as any } as GameState,
      newPermanent as any
    );
    movedCards.push(manifestedCard, ...rest);
    movedPermanentIds.push(...newPermanent.map((perm: any) => String(perm?.id || '').trim()).filter(Boolean));
    log.push(
      `${playerId} manifested ${String(manifestedCard?.name || 'a card')} from among the top ${looked.length} card(s) of their library`
    );
    if (rest.length > 0) {
      log.push(`${playerId} put ${rest.length} remaining looked card(s) into their graveyard`);
    }
  }

  return {
    applied: true,
    state: nextState,
    log,
    lastMovedCards: movedCards,
  };
}
