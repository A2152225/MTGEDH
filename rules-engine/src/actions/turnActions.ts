/**
 * actions/turnActions.ts
 * 
 * Turn-based actions that happen automatically at specific steps.
 * Rule 703: These don't use the stack.
 */

import type { GameState } from '../../../shared/src';
import type { EngineResult, ActionContext } from '../core/types';
import { RulesEngineEvent } from '../core/events';
import { GamePhase, GameStep } from './gamePhases';
import {
  checkEmptyLibraryDrawWin,
  checkUpkeepWinConditions,
  resolveSpecialUpkeepOutcomes,
  clearEndOfTurnWinLossEffects,
} from '../winEffectCards';
import {
  applyOracleScannerWinToState,
  findOracleScannerUpkeepWin,
} from './stateBasedActionsOracleScannerWins';
import { consumeNextCombatPhaseSkipEffect, consumeNextDrawStepSkipEffect, findStaticSkipDrawStepSource } from '../phaseTransitionTriggers';
import { applyOptionalDrawStepSkipLifeToState } from '../optionalDrawStepSkipLife';
import { clearFutureSpellEffects } from '../futureSpellEffects';
import { removeExpiredShields } from '../keywordAbilities/regeneration';
import { removeControlEffects, syncControlFromRegistry } from '../controlEffectRegistry';

function normalizeOptionalUntapText(value: unknown): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeStaticEffectText(value: unknown): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function staticEffectAppliesToPlayer(effect: any, playerId: string): boolean {
  const normalizedPlayerId = String(playerId || '').trim();
  const controllerId = String(effect?.controllerId || '').trim();
  const targetText = normalizeStaticEffectText(effect?.target?.text || effect?.target?.raw || '');

  if (!targetText) return false;
  if (targetText === 'players' || targetText === 'each player') return true;
  if (targetText === 'you') return controllerId === normalizedPlayerId;
  if (targetText === 'each opponent' || targetText === 'your opponents' || targetText === 'each other player') {
    return Boolean(controllerId) && controllerId !== normalizedPlayerId;
  }

  return false;
}

function playerHasNoMaximumHandSize(state: GameState, playerId: string): boolean {
  const player = state.players.find(p => p.id === playerId) as any;
  if (!player) return false;

  if (player.maxHandSize === Infinity) return true;

  const emblemTexts = Array.isArray(player.emblems)
    ? player.emblems.flatMap((emblem: any) => [emblem?.text, emblem?.oracleText, emblem?.oracle_text].filter(Boolean))
    : [];
  if (emblemTexts.some((text: unknown) => /no maximum hand size/i.test(String(text || '')))) return true;

  const staticAbilityGrantEffects = Array.isArray((state as any).staticAbilityGrantEffects)
    ? (state as any).staticAbilityGrantEffects
    : [];
  return staticAbilityGrantEffects.some((effect: any) => {
    const texts = Array.isArray(effect?.effectText) ? effect.effectText : [];
    return texts.some((text: unknown) => normalizeStaticEffectText(text) === 'have no maximum hand size')
      && staticEffectAppliesToPlayer(effect, playerId);
  });
}

function getPermanentOptionalUntapText(permanent: any): string {
  return normalizeOptionalUntapText([
    permanent?.oracle_text,
    permanent?.oracleText,
    permanent?.text,
    permanent?.card?.oracle_text,
    permanent?.card?.oracleText,
    permanent?.card?.text,
  ].filter(Boolean).join(' '));
}

function permanentHasOptionalUntapChoice(permanent: any): boolean {
  if (permanent?.optionalUntapChoice === true) return true;

  const text = getPermanentOptionalUntapText(permanent);
  if (!text) return false;

  return /you may choose not to untap .+? during your untap step/.test(text);
}

function getChosenOptionalUntapIds(state: GameState, activePlayerId: string): Set<string> {
  const rawChoices = (state as any).optionalUntapChoices;
  const chosen = new Set<string>();
  const add = (value: unknown) => {
    const id = String(value || '').trim();
    if (id) chosen.add(id);
  };

  if (Array.isArray(rawChoices)) {
    rawChoices.forEach(add);
    return chosen;
  }

  if (!rawChoices || typeof rawChoices !== 'object') return chosen;

  const playerChoices = rawChoices[activePlayerId];
  if (Array.isArray(playerChoices)) {
    playerChoices.forEach(add);
  } else if (playerChoices && typeof playerChoices === 'object') {
    for (const [permanentId, selected] of Object.entries(playerChoices)) {
      if (selected === true) add(permanentId);
    }
  }

  for (const [permanentId, selected] of Object.entries(rawChoices)) {
    if (selected === true) add(permanentId);
  }

  return chosen;
}

/**
 * Execute turn-based action for untap step
 * Rule 703.4c: Active player untaps all their permanents
 */
export function executeUntapStep(
  state: GameState,
  activePlayerId: string
): { state: GameState; logs: string[] } {
  const logs: string[] = [];
  const chosenOptionalUntapIds = getChosenOptionalUntapIds(state, activePlayerId);
  
  // Count tapped permanents controlled by active player
  const tappedCount = (state.battlefield || []).filter(
    (perm: any) => perm.controller === activePlayerId && perm.tapped
  ).length;
  
  if (tappedCount > 0) {
    logs.push(`${activePlayerId} untaps ${tappedCount} permanents`);
  }
  
  // Expire "until your next turn" style temporary effects such as detain.
  const updatedBattlefield = (state.battlefield || []).map((perm: any) => {
    const expiringTurnEffects = Array.isArray(perm?.temporaryEffects)
      ? perm.temporaryEffects.filter((effect: any) => String(effect?.expiresOnControllerTurn || '').trim() === activePlayerId)
      : [];
    const remainingTemporaryEffects = Array.isArray(perm?.temporaryEffects)
      ? perm.temporaryEffects.filter((effect: any) => String(effect?.expiresOnControllerTurn || '').trim() !== activePlayerId)
      : [];
    const remainingModifiers = Array.isArray(perm?.modifiers)
      ? perm.modifiers.filter((entry: any) => String(entry?.expiresOnControllerTurn || '').trim() !== activePlayerId)
      : perm?.modifiers;
    const expiringGrantedAbilitySet = new Set(
      expiringTurnEffects
        .flatMap((effect: any) => Array.isArray(effect?.grantedAbilities) ? effect.grantedAbilities : [])
        .map((ability: unknown) => String(ability || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const remainingGrantedAbilities = Array.isArray(perm?.grantedAbilities)
      ? perm.grantedAbilities.filter((ability: unknown) => !expiringGrantedAbilitySet.has(String(ability || '').trim().toLowerCase()))
      : [];
    const skipUntapForStep = expiringTurnEffects.some(
      (effect: any) => String(effect?.description || '').trim().toLowerCase() === "doesn't untap during your next untap step"
    );
    const chooseNotToUntap =
      perm.controller === activePlayerId &&
      perm.tapped === true &&
      chosenOptionalUntapIds.has(String(perm?.id || '').trim()) &&
      permanentHasOptionalUntapChoice(perm);

    if (perm.controller === activePlayerId) {
      return {
        ...perm,
        tapped: (skipUntapForStep || chooseNotToUntap) ? perm.tapped : false,
        ...(remainingTemporaryEffects.length > 0 ? { temporaryEffects: remainingTemporaryEffects } : { temporaryEffects: undefined }),
        ...(remainingGrantedAbilities.length > 0 ? { grantedAbilities: remainingGrantedAbilities } : { grantedAbilities: undefined }),
        ...(Array.isArray(remainingModifiers) ? { modifiers: remainingModifiers.length > 0 ? remainingModifiers : undefined } : {}),
        effectivePower: undefined,
        effectiveToughness: undefined,
      };
    }
    return {
      ...perm,
      ...(remainingTemporaryEffects.length > 0 ? { temporaryEffects: remainingTemporaryEffects } : { temporaryEffects: undefined }),
      ...(remainingGrantedAbilities.length > 0 ? { grantedAbilities: remainingGrantedAbilities } : { grantedAbilities: undefined }),
      ...(Array.isArray(remainingModifiers) ? { modifiers: remainingModifiers.length > 0 ? remainingModifiers : undefined } : {}),
      effectivePower: undefined,
      effectiveToughness: undefined,
    };
  });
  
  return {
    state: { ...state, battlefield: updatedBattlefield },
    logs,
  };
}

/**
 * Execute turn-based action for draw step
 * Rule 703.4d: Active player draws a card
 */
export function executeDrawStep(
  state: GameState,
  activePlayerId: string,
  context: ActionContext,
  gameId: string
): { state: GameState; logs: string[] } {
  const logs: string[] = [];
  const skipResult = consumeNextDrawStepSkipEffect(state, activePlayerId);
  if (skipResult.skippedBy) {
    logs.push(`${activePlayerId} skips their draw step due to ${skipResult.skippedBy}`);
    return { state: skipResult.state, logs };
  }

  state = skipResult.state;
  const staticSkipSource = findStaticSkipDrawStepSource(state, activePlayerId);
  if (staticSkipSource) {
    logs.push(`${activePlayerId} skips their draw step due to ${staticSkipSource}`);
    const skipLife = applyOptionalDrawStepSkipLifeToState(state, activePlayerId);
    logs.push(...skipLife.logs);
    return { state: skipLife.state, logs };
  }

  const player = state.players.find(p => p.id === activePlayerId);
  
  if (!player) {
    return { state, logs: ['Player not found'] };
  }
  
  const library = [...(player.library || [])];
  if (library.length === 0) {
    const winCheck = checkEmptyLibraryDrawWin(activePlayerId, 0, (state.battlefield || []) as any, state.players as any, ((state as any).winLossEffects || []) as any);
    if (winCheck.playerWins) {
      logs.push(...winCheck.log);
      logs.push(`${activePlayerId} wins the game`);
      return {
        state: {
          ...state,
          winner: activePlayerId,
          status: 'finished' as any,
          winReason: winCheck.winReason as any,
        } as GameState,
        logs,
      };
    }

    logs.push(`${activePlayerId} cannot draw (empty library)`);
    if (winCheck.blockedBy) {
      logs.push(...winCheck.log);
    }
    return { state, logs };
  }
  
  const [drawnCard] = library.splice(0, 1);
  logs.push(`${activePlayerId} draws a card`);
  
  const updatedPlayers = state.players.map(p =>
    p.id === activePlayerId
      ? { ...p, library, hand: [...(p.hand || []), drawnCard] }
      : p
  );
  
  context.emit({
    type: RulesEngineEvent.CARD_DRAWN,
    timestamp: Date.now(),
    gameId,
    data: { playerId: activePlayerId, cardId: drawnCard.id },
  });
  
  return {
    state: { ...state, players: updatedPlayers },
    logs,
  };
}

/**
 * Execute turn-based action for cleanup step
 * Rule 703.4n/p: Discard to hand size, remove damage
 */
export function executeCleanupStep(
  state: GameState,
  activePlayerId: string
): { state: GameState; logs: string[]; discardRequired: number } {
  const logs: string[] = [];
  const player = state.players.find(p => p.id === activePlayerId);
  
  if (!player) {
    return { state, logs: ['Player not found'], discardRequired: 0 };
  }
  
  // Check for discard requirement
  // Note: Default max hand size is 7, but can be modified by effects
  // Read from player state if available, otherwise use default
  const maxHandSize = playerHasNoMaximumHandSize(state, activePlayerId)
    ? Number.POSITIVE_INFINITY
    : ((player as any).maxHandSize ?? 7);
  const handSize = (player.hand || []).length;
  const discardRequired = Math.max(0, handSize - maxHandSize);

  if (!Number.isFinite(maxHandSize)) {
    logs.push(`${activePlayerId} has no maximum hand size`);
  }
  
  if (discardRequired > 0) {
    logs.push(`${activePlayerId} must discard ${discardRequired} cards`);
  }
  
  // Remove damage from all permanents on centralized battlefield
  const updatedBattlefield = (state.battlefield || []).map((perm: any) => {
    const expiringTemporaryEffects = Array.isArray(perm?.temporaryEffects)
      ? perm.temporaryEffects.filter((effect: any) => effect?.expiresAt === 'end_of_turn' || effect?.expiresAt === 'end_of_combat')
      : [];
    const remainingTemporaryEffects = Array.isArray(perm?.temporaryEffects)
      ? perm.temporaryEffects.filter((effect: any) => effect?.expiresAt !== 'end_of_turn' && effect?.expiresAt !== 'end_of_combat')
      : [];
    const expiringGrantedAbilitySet = new Set(
      expiringTemporaryEffects
        .flatMap((effect: any) => Array.isArray(effect?.grantedAbilities) ? effect.grantedAbilities : [])
        .map((ability: unknown) => String(ability || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const remainingGrantedAbilities = Array.isArray(perm?.grantedAbilities)
      ? perm.grantedAbilities.filter((ability: unknown) => !expiringGrantedAbilitySet.has(String(ability || '').trim().toLowerCase()))
      : [];
    const remainingModifiers = Array.isArray(perm?.modifiers)
      ? perm.modifiers.filter((modifier: any) => modifier?.duration !== 'end_of_turn' && modifier?.duration !== 'end_of_combat')
      : [];
    const expiringBasicLandTypeModifier = Array.isArray(perm?.modifiers)
      ? perm.modifiers.find((modifier: any) => modifier?.duration === 'end_of_turn' && modifier?.type === 'setBasicLandType')
      : undefined;
    const restoredPermanent = expiringBasicLandTypeModifier
      ? {
          ...perm,
          type_line: expiringBasicLandTypeModifier.originalTypeLine,
          subtypes: expiringBasicLandTypeModifier.originalSubtypes,
          grantedTypes: expiringBasicLandTypeModifier.originalGrantedTypes,
          card: {
            ...(perm.card || {}),
            type_line: expiringBasicLandTypeModifier.originalCardTypeLine,
            subtypes: expiringBasicLandTypeModifier.originalCardSubtypes,
            basicLandType: undefined,
          },
        }
      : perm;

    return {
      ...restoredPermanent,
      counters: {
        ...restoredPermanent.counters,
        damage: 0,
      },
      damageSourceIds: [],
      ...(remainingTemporaryEffects.length > 0 ? { temporaryEffects: remainingTemporaryEffects } : { temporaryEffects: undefined }),
      ...(remainingGrantedAbilities.length > 0 ? { grantedAbilities: remainingGrantedAbilities } : { grantedAbilities: undefined }),
      ...(remainingModifiers.length > 0 ? { modifiers: remainingModifiers } : { modifiers: undefined }),
    };
  });
  const expiringControlChangeEffects = Array.isArray((state as any).controlChangeEffects)
    ? ((state as any).controlChangeEffects as any[]).filter(
        effect => String(effect?.duration || '').trim() === 'until_end_of_turn'
      )
    : [];
  // Layer 2: control is derived from the registry. Drop the expiring entries and re-derive; a permanent still
  // under a newer effect (e.g. a Control Magic attached after the Threaten) keeps that controller.
  const controlState: any = {
    ...state,
    battlefield: updatedBattlefield.map((perm: any) => ({ ...perm })),
    controlChangeEffects: Array.isArray((state as any).controlChangeEffects) ? [...(state as any).controlChangeEffects] : undefined,
    permanentControlEffects: Array.isArray((state as any).permanentControlEffects) ? [...(state as any).permanentControlEffects] : undefined,
  };
  if (expiringControlChangeEffects.length > 0) {
    const expiring = new Set(expiringControlChangeEffects);
    removeControlEffects(controlState, (entry: any) => expiring.has(entry));
  }
  const controlChanges = syncControlFromRegistry(controlState);
  const battlefieldAfterControlRevert = controlState.battlefield;
  const remainingControlChangeEffects = Array.isArray(controlState.controlChangeEffects) ? controlState.controlChangeEffects : [];
  if (controlChanges.length > 0) {
    logs.push(`Control reverts for ${controlChanges.length} permanent(s)`);
  }
  
  logs.push('Damage removed from all permanents');
  
  const clearedState = clearFutureSpellEffects(
    clearEndOfTurnWinLossEffects({
      ...state,
      battlefield: battlefieldAfterControlRevert,
      controlChangeEffects: remainingControlChangeEffects,
      ...(controlState.permanentControlEffects ? { permanentControlEffects: controlState.permanentControlEffects } : {}),
    } as GameState)
  );
  const remainingRegenerationShields = removeExpiredShields(
    Array.isArray((clearedState as any).regenerationShields)
      ? ((clearedState as any).regenerationShields as any[])
      : []
  );

  return {
    state: {
      ...(clearedState as any),
      regenerationShields: remainingRegenerationShields,
    } as GameState,
    logs,
    discardRequired,
  };
}

/**
 * Execute turn-based action for current step
 */
export function executeTurnBasedAction(
  gameId: string,
  state: GameState,
  context: ActionContext
): EngineResult<GameState> {
  const activePlayer = state.players[state.activePlayerIndex || 0];
  const step = state.step;
  let currentState = state;
  const allLogs: string[] = [];
  
  // Handle step-based actions using shared GameStep values
  if (step === GameStep.UNTAP) {
    const result = executeUntapStep(currentState, activePlayer.id);
    currentState = result.state;
    allLogs.push(...result.logs);
  } else if (step === GameStep.DRAW) {
    const result = executeDrawStep(currentState, activePlayer.id, context, gameId);
    currentState = result.state;
    allLogs.push(...result.logs);
  } else if (step === GameStep.CLEANUP) {
    const result = executeCleanupStep(currentState, activePlayer.id);
    currentState = result.state;
    allLogs.push(...result.logs);
  } else if (step === GameStep.UPKEEP) {
    allLogs.push('Upkeep step begins');
    const specialOutcome = resolveSpecialUpkeepOutcomes(currentState, activePlayer.id);
    currentState = specialOutcome.state;
    allLogs.push(...specialOutcome.log);
    if ((currentState as any).status === 'finished') {
      return { next: currentState, log: allLogs };
    }

    const oracleUpkeepWin = findOracleScannerUpkeepWin(currentState, activePlayer.id);
    if (oracleUpkeepWin) {
      currentState = applyOracleScannerWinToState(currentState, oracleUpkeepWin);
      allLogs.push(`${oracleUpkeepWin.winner} wins the game`);
    } else {
      const player = currentState.players.find(p => p.id === activePlayer.id);
      const librarySize = (player?.library || []).length;
      const handSize = (player?.hand || []).length;
      const graveyardCreatureCount = (player?.graveyard || []).filter((card: any) =>
        String(card?.type_line || '').toLowerCase().includes('creature')
      ).length;
      const upkeepWinCheck = checkUpkeepWinConditions(
        activePlayer.id,
        librarySize,
        handSize,
        graveyardCreatureCount,
        (currentState.battlefield || []) as any,
        currentState.players as any,
        ((currentState as any).winLossEffects || []) as any,
      );
      allLogs.push(...(upkeepWinCheck.log || []));
      if (upkeepWinCheck.playerWins) {
        currentState = {
          ...currentState,
          winner: activePlayer.id,
          gameOver: true,
          status: 'finished' as any,
          winReason: upkeepWinCheck.winReason as any,
        } as GameState;
        allLogs.push(`${activePlayer.id} wins the game`);
      }
    }
  } else if (step === GameStep.MAIN1 || step === GameStep.MAIN2) {
    allLogs.push('Main phase');
  } else if (step === GameStep.BEGIN_COMBAT) {
    const skipCombat = consumeNextCombatPhaseSkipEffect(currentState, String(activePlayer.id));
    if (skipCombat.skippedBy) {
      allLogs.push(`${activePlayer.id} skips their combat phase due to ${skipCombat.skippedBy}`);
      currentState = {
        ...skipCombat.state,
        phase: GamePhase.POSTCOMBAT_MAIN,
        step: GameStep.MAIN2,
        priorityPasses: 0,
      } as typeof currentState;
    } else {
      currentState = skipCombat.state;
      allLogs.push('Beginning of combat');
    }
  } else if (step === GameStep.END) {
    allLogs.push('End step begins');
  } else {
    allLogs.push(`Step: ${step}`);
  }
  
  context.emit({
    type: RulesEngineEvent.STEP_STARTED,
    timestamp: Date.now(),
    gameId,
    data: { step, phase: state.phase },
  });
  
  return { next: currentState, log: allLogs };
}
