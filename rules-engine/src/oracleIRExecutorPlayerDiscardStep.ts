// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: discardSelectorRequiresPlayerChoice, handCardMatchesDiscardTarget,
// buildDiscardSelectionOptionsForPlayer, collectDiscardSelectionOptionsForStep,
// buildDiscardSelectionOptions, applyDiscardStep.
// Public entries: discardSelectorRequiresPlayerChoice,
// buildDiscardSelectionOptionsForPlayer, collectDiscardSelectionOptionsForStep,
// buildDiscardSelectionOptions, applyDiscardStep.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep, OracleObjectSelector } from './oracleIR';
import { evaluateOracleStepUnlessCondition } from './oracleIRExecutorConditionalStepSupport';
import { cardMatchesLookChooseSelector } from './oracleIRExecutorPlayerLookChooseSelector';
import { getColorsFromObject } from './oracleIRExecutorManaUtils';
import {
  buildPlayerZoneBridgeOptions,
  filterChosenHandCardIds,
  getNormalizedChosenIds,
  resolveStepAmountForPlayer,
  withDiscardLedgerFlags,
} from './oracleIRExecutorPlayerStepShared';
import type { PlayerStepHandlerResult } from './oracleIRExecutorPlayerStepTypes';
import { applyHandExileChoiceStep, isHandExileChoiceStep } from './oracleIRExecutorExileFromHandChoice';
import {
  discardCardsForPlayer,
  discardSpecificCardsForPlayer,
  quantityToNumber,
  resolvePlayers as resolvePlayersUnfiltered,
} from './oracleIRExecutorPlayerUtils';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { discardUpToLimit } from './oracleIRExecutorDiscardUpTo';
import { readPlayerZoneCards } from './oracleIRExecutorPlayerZoneAccess';
import { playerProtectedFromOpponentDiscard } from './sacrificeCauseProtection';

function splicedCardNames(state: GameState, ctx: OracleIRExecutionContext): Set<string> {
  const names = new Set<string>();
  const add = (value: unknown) => {
    const name = String((value as any)?.name || value || '').trim().toLowerCase();
    if (name && name !== 'spliced') names.add(name);
  };
  const visit = (card: any) => {
    if (!card) return;
    for (const list of [card.splicedCardNames, card.card?.splicedCardNames]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) add(entry);
    }
  };
  const targetSpellId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
  for (const card of [...(ctx.lastMovedCards || []), ...((state.stack || []) as any[])]) visit(card);
  if (targetSpellId) {
    for (const player of state.players || []) {
      for (const zone of ['graveyard', 'exile', 'hand'] as const) {
        const cards = Array.isArray((player as any)?.[zone]) ? (player as any)[zone] : [];
        for (const card of cards) {
          if (String(card?.id || card?.counteredStackItemId || '') === targetSpellId) visit(card);
        }
      }
    }
  }
  return names;
}

function isDiscardEntireHandStep(step: { raw?: string; amount?: { kind?: string } }): boolean {
  if ((step.amount as any)?.kind === 'all') return true;
  return /discard(?:s)? (?:your|their|his or her|that player's) hand/i.test(String(step.raw || ''));
}

function resolvePlayers(state: GameState, who: any, ctx: OracleIRExecutionContext): PlayerID[] {
  return resolvePlayersUnfiltered(state, who, ctx).filter((id) =>
    !playerProtectedFromOpponentDiscard((state as any).battlefield, String(id), (ctx as any)?.controllerId),
  );
}

export function discardSelectorRequiresPlayerChoice(
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
): boolean {
  if ((step.amount as any)?.kind === 'any_number') return true;
  if (discardUpToLimit(step) !== null) return true;
  if (isDiscardEntireHandStep(step)) return false;
  if (step.target) return true;

  const amountRaw = String((step.amount as any)?.raw || '').trim().toLowerCase();
  if (
    (step.amount as any)?.kind === 'reference_amount' &&
    /card with that name/.test(amountRaw)
  ) {
    return true;
  }

  const staticAmount = quantityToNumber(step.amount);
  return staticAmount === null || staticAmount > 0;
}

function cardMatchesChosenColorForDiscard(card: any, chosenColor: string): boolean {
  const normalized = String(chosenColor || '').trim().toLowerCase();
  if (!normalized) return false;
  const letterMap: Record<string, string> = {
    white: 'W',
    blue: 'U',
    black: 'B',
    red: 'R',
    green: 'G',
    w: 'W',
    u: 'U',
    b: 'B',
    r: 'R',
    g: 'G',
  };
  const letter = letterMap[normalized] || normalized.slice(0, 1).toUpperCase();
  return getColorsFromObject(card).some((entry) => String(entry || '').trim().toUpperCase() === letter);
}

function handCardMatchesDiscardTarget(
  card: any,
  target: OracleObjectSelector | undefined,
  ctx?: OracleIRExecutionContext,
): boolean {
  if (!target) return true;
  const text = String((target as any)?.text || (target as any)?.raw || '').trim();
  if (!text) return true;
  const normalized = text
    .replace(/^any number of\s+/i, '')
    .replace(/\s+cards?$/i, '')
    .trim();
  if (!normalized) return true;
  // A bound reference ("that card", "it") names the chosen card itself; it has no card-type filter.
  if (/^(?:that|it|them|those|that card|those cards)$/i.test(normalized)) return true;
  const chosenType = String(
    ctx?.selectorContext?.chosenCreatureType || (ctx as { chosenCreatureType?: string }).chosenCreatureType || '',
  ).trim();
  const chosenColor = String(
    ctx?.selectorContext?.chosenColor || (ctx as { chosenColor?: string }).chosenColor || '',
  ).trim();
  if (/of that color/i.test(text)) {
    return Boolean(chosenColor) && cardMatchesChosenColorForDiscard(card, chosenColor);
  }
  const xValue = Number(ctx?.xValue);
  const manaLimit = /mana value\s+x\s+or less/i.test(normalized) && Number.isFinite(xValue)
    ? xValue
    : undefined;
  return cardMatchesLookChooseSelector(card, normalized, manaLimit, chosenType);
}

/**
 * "You choose a nonland card from it. That player discards that card." (revealedHandChoice): the
 * controller picks from the revealed player's hand. Returns the chooser, or null for ordinary discards.
 */
function revealedHandChooserId(
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
  ctx: OracleIRExecutionContext | undefined,
): PlayerID | null {
  const chooserKind = String((step as any)?.chooser?.kind || '');
  if ((step as any)?.revealedHandChoice !== true && chooserKind !== 'you') return null;
  const controllerId = String(ctx?.controllerId || '').trim();
  return controllerId ? (controllerId as PlayerID) : null;
}

export function buildDiscardSelectionOptionsForPlayer(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
  ctx: OracleIRExecutionContext,
  playerId: PlayerID,
): {
  readonly playerId: PlayerID;
  readonly handOwnerPlayerId?: PlayerID;
  readonly options: readonly { id: string; label: string; description?: string; imageUrl?: string }[];
  readonly discardCount: number;
  readonly minDiscardCount?: number;
  readonly maxDiscardCount?: number;
  readonly anyNumberDiscard?: boolean;
  readonly currentHandSize: number;
  readonly maxHandSize: number;
} | null {
  const player = state.players.find((candidate) => candidate.id === playerId) as any;
  const hand = Array.isArray(player?.hand) ? player.hand : [];
  const revealedChooserId = revealedHandChooserId(step, ctx);
  if (hand.length === 0 && !revealedChooserId) return null;

  const eligibleHand = step.target
    ? hand.filter((card: any) => handCardMatchesDiscardTarget(card, step.target, ctx))
    : hand;

  const options = eligibleHand
    .map((card: any) => {
      const id = String(card?.id || card?.card?.id || '').trim();
      if (!id) return null;
      const name = String(card?.name || card?.card?.name || 'Unknown').trim() || 'Unknown';
      return {
        id,
        label: name,
        description: name,
        imageUrl: card?.imageUrl || card?.image_url || card?.image_uris?.normal || card?.card?.image_uris?.normal,
      };
    })
    .filter((option): option is NonNullable<typeof option> => Boolean(option));

  if (revealedChooserId) {
    // The chooser sees the revealed hand's eligible cards (validated against that hand), even a lone one.
    const revealedAmount = resolveStepAmountForPlayer(
      state,
      ctx.controllerId,
      step.amount,
      ctx,
      playerId,
      { whereX: step.whereX },
    );
    const revealedDiscardCount = Math.min(Math.max(0, (revealedAmount ?? 1) | 0), options.length);
    return {
      playerId: revealedChooserId,
      handOwnerPlayerId: playerId,
      options,
      discardCount: revealedDiscardCount,
      currentHandSize: hand.length,
      maxHandSize: Math.max(0, hand.length - revealedDiscardCount),
    };
  }

  const upToLimit = discardUpToLimit(step);
  if ((step.amount as any)?.kind === 'any_number' || upToLimit !== null) {
    if (options.length === 0) return null;
    const oneOrMore = /\bone or more\b/i.test(String(step.raw || ''));
    return {
      playerId,
      options,
      discardCount: 0,
      minDiscardCount: oneOrMore ? 1 : 0,
      maxDiscardCount: upToLimit !== null ? Math.min(upToLimit, options.length) : options.length,
      anyNumberDiscard: true,
      currentHandSize: hand.length,
      maxHandSize: 0,
    };
  }

  if (options.length === 0) return null;

  const amount = resolveStepAmountForPlayer(
    state,
    ctx.controllerId,
    step.amount,
    ctx,
    playerId,
    { whereX: step.whereX },
  );
  if (amount === null || amount <= 0) return null;

  const discardCount = Math.min(Math.max(0, amount | 0), options.length);
  if (options.length <= discardCount) return null;

  return {
    playerId,
    options,
    discardCount,
    currentHandSize: options.length,
    maxHandSize: Math.max(0, options.length - discardCount),
  };
}

export function collectDiscardSelectionOptionsForStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
  ctx: OracleIRExecutionContext,
): Array<NonNullable<ReturnType<typeof buildDiscardSelectionOptionsForPlayer>>> {
  const players = resolvePlayers(state, step.who, ctx);
  return players
    .map((playerId) => buildDiscardSelectionOptionsForPlayer(state, step, ctx, playerId))
    .filter((built): built is NonNullable<typeof built> => Boolean(built));
}

export function buildDiscardSelectionOptions(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
  ctx: OracleIRExecutionContext,
): {
  readonly playerId: PlayerID;
  readonly handOwnerPlayerId?: PlayerID;
  readonly options: readonly { id: string; label: string; description?: string; imageUrl?: string }[];
  readonly discardCount: number;
  readonly minDiscardCount?: number;
  readonly maxDiscardCount?: number;
  readonly anyNumberDiscard?: boolean;
  readonly currentHandSize: number;
  readonly maxHandSize: number;
} | null {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length !== 1) return null;

  return buildDiscardSelectionOptionsForPlayer(state, step, ctx, players[0]);
}

export function applyDiscardStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'discard' }>,
  ctx: OracleIRExecutionContext
): PlayerStepHandlerResult {
  if (isHandExileChoiceStep(step)) return applyHandExileChoiceStep(state, step, ctx);
  const bridgeOptions = buildPlayerZoneBridgeOptions(ctx, 'discard');
  const unlessCondition = step.unlessCondition;
  if (unlessCondition) {
    const unlessResult = evaluateOracleStepUnlessCondition(unlessCondition, state, ctx);
    if (unlessResult === true) {
      return {
        applied: true,
        state,
        log: [`Skipped discard (${unlessCondition.raw}): ${step.raw}`],
        lastDiscardedCardCount: 0,
        lastDiscardedCards: [],
      };
    }
    if (unlessResult === null) {
      return {
        applied: false,
        message: `Skipped discard (unsupported unless condition): ${step.raw}`,
        reason: 'unsupported_condition_clause',
      };
    }
  }

  if (/each card with the same name as a card spliced onto (?:that|this) spell/i.test(String(step.raw || ''))) {
    const players = resolvePlayers(state, step.who, ctx);
    if (players.length !== 1) {
      return {
        applied: false,
        message: `Skipped discard (unsupported player selector): ${step.raw}`,
        reason: 'unsupported_player_selector',
      };
    }
    const names = splicedCardNames(state, ctx);
    const playerId = players[0];
    const player = state.players.find((entry) => entry.id === playerId) as any;
    const hand = readPlayerZoneCards(state, playerId, player, 'hand');
    const matchingIds = names.size === 0
      ? []
      : hand
        .filter((card: any) => names.has(String(card?.name || card?.card?.name || '').trim().toLowerCase()))
        .map((card: any) => String(card?.id || '').trim())
        .filter(Boolean);
    if (matchingIds.length === 0) {
      return {
        applied: true,
        state,
        log: [names.size === 0 ? `No card was spliced onto that spell: ${step.raw}` : `${playerId} discards 0 spliced-name cards: ${step.raw}`],
        lastDiscardedCardCount: 0,
        lastDiscardedCards: [],
      };
    }
    const discarded = discardSpecificCardsForPlayer(state, playerId, matchingIds, bridgeOptions);
    if (!discarded.applied) {
      return {
        applied: false,
        message: `Skipped discard (failed to apply): ${step.raw}`,
        reason: 'failed_to_apply',
      };
    }
    return withDiscardLedgerFlags(
      {
        applied: true,
        state: discarded.state,
        log: discarded.log,
        lastDiscardedCardCount: discarded.discardedCount,
        lastDiscardedCards: discarded.discardedCards,
        lastMovedCards: discarded.discardedCards,
      },
      discarded.ledgerRecordedViaBridge,
    );
  }

  const upToLimit = discardUpToLimit(step);
  if ((step.amount as any)?.kind === 'any_number' || upToLimit !== null) {
    const players = resolvePlayers(state, step.who, ctx);
    if (players.length === 0) {
      return {
        applied: false,
        message: `Skipped discard (unsupported player selector): ${step.raw}`,
        reason: 'unsupported_player_selector',
      };
    }

    // Only hand cards are discard choices: a trigger's bound objects (the entering creature, a
    // chosen target) are not "cards you chose to discard".
    const handCardIds = new Set<string>(players.flatMap((playerId) => {
      const owner = state.players.find((entry) => entry.id === playerId) as any;
      return (Array.isArray(owner?.hand) ? owner.hand : []).map((card: any) => String(card?.id || '').trim());
    }));
    const boundIds = getNormalizedChosenIds(ctx);
    const chosenIds = boundIds.filter((id) => handCardIds.has(id));
    const discardAnswered = (ctx.selectorContext as { discardSelectionAnswered?: boolean } | undefined)?.discardSelectionAnswered === true;
    const oneOrMore = /\bone or more\b/i.test(String(step.raw || ''));
    if (chosenIds.length === 0) {
      // A trigger's bound permanent (the creature that entered) is not a discard answer.
      // Only an answered discard whose cards have already left the hand counts as done.
      if (discardAnswered && boundIds.length > 0) {
        return {
          applied: true,
          state,
          log: [`${players[0]} already discarded ${boundIds.length} card(s): ${step.raw}`],
          lastDiscardedCardCount: boundIds.length,
          lastDiscardedCards: [],
        };
      }
      if (discardAnswered && !oneOrMore) {
        return {
          applied: true,
          state,
          log: [`${players[0]} discards 0 card(s): ${step.raw}`],
          lastDiscardedCardCount: 0,
          lastDiscardedCards: [],
        };
      }
      if (ctx.interactivePlayerChoices) {
        if (players.length !== 1) {
          return {
            applied: false,
            message: `Skipped discard (requires any-number card choice): ${step.raw}`,
            reason: 'player_choice_required',
            options: {
              classification: 'player_choice',
              metadata: { minCards: 0, maxCards: Math.max(...players.map((playerId) => {
                const player = state.players.find(p => p.id === playerId) as any;
                return Array.isArray(player?.hand) ? player.hand.length : 0;
              }), 0) },
            },
          };
        }
        const built = buildDiscardSelectionOptions(state, step, ctx);
        if (!built || built.options.length === 0) {
          return {
            applied: true,
            state,
            log: [`${players[0]} discards 0 card(s): ${step.raw}`],
            lastDiscardedCardCount: 0,
            lastDiscardedCards: [],
          };
        }
      }
      return {
        applied: false,
        message: `Skipped discard (requires any-number card choice): ${step.raw}`,
        reason: 'player_choice_required',
        options: {
          classification: 'player_choice',
          metadata: { minCards: 0, maxCards: Math.max(...players.map((playerId) => {
            const player = state.players.find(p => p.id === playerId) as any;
            return Array.isArray(player?.hand) ? player.hand.length : 0;
          }), 0) },
        },
      };
    }

    if (players.length !== 1) {
      return {
        applied: false,
        message: `Skipped discard (requires deterministic player binding): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    const validIds = new Set(
      (Array.isArray((state.players.find(p => p.id === players[0]) as any)?.hand)
        ? (state.players.find(p => p.id === players[0]) as any).hand
        : [])
        .filter((card: any) => handCardMatchesDiscardTarget(card, step.target, ctx))
        .map((card: any) => String(card?.id || '').trim())
        .filter(Boolean)
    );
    const validChosenIds = chosenIds.filter(id => validIds.has(id));
    const filteredChosenIds = upToLimit !== null ? validChosenIds.slice(0, upToLimit) : validChosenIds;

    const result = discardSpecificCardsForPlayer(state, players[0], filteredChosenIds, bridgeOptions);
    if (!result.applied) {
      return {
        applied: false,
        message: `Skipped discard (chosen card unavailable): ${step.raw}`,
        reason: 'failed_to_apply',
        options: { persist: false },
      };
    }
    if (result.halted) {
      return withDiscardLedgerFlags({
        applied: true,
        state,
        log: [],
        lastDiscardedCardCount: 0,
        lastDiscardedCards: [],
      });
    }

    return withDiscardLedgerFlags({
      applied: true,
      state: result.state,
      log: result.log,
      lastDiscardedCardCount: result.discardedCount,
      lastGreatestDiscardedCardCount: result.discardedCount,
      lastDiscardedCards: result.discardedCards,
      lastMovedCards: result.discardedCards,
    }, result.ledgerRecordedViaBridge);
  }

  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped discard (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  if (step.downToFewest) {
    const handSize = (playerId: string): number => {
      const player = state.players.find((entry) => entry.id === playerId) as any;
      return readPlayerZoneCards(state, playerId, player, 'hand').length;
    };
    const fewest = Math.min(...players.map(handSize));
    if (players.some((playerId) => handSize(playerId) > fewest)) {
      return {
        applied: false,
        message: `Each player must discard down to ${fewest} card(s): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
    return withDiscardLedgerFlags({
      applied: true,
      state,
      log: [`No cards discarded; each player already has ${fewest} or fewer cards: ${step.raw}`],
      lastDiscardedCardCount: 0,
      lastDiscardedCards: [],
    });
  }

  if (step.amount.kind === 'all') {
    let nextState = state;
    const log: string[] = [];
    let totalDiscarded = 0;
    const allDiscarded: any[] = [];
    const countByPlayer: Record<string, number> = Object.fromEntries(players.map((id) => [id, 0]));
    let ledgerRecordedViaBridge = false;
    for (const playerId of players) {
      const player = nextState.players.find((entry) => entry.id === playerId) as any;
      const hand = readPlayerZoneCards(nextState, playerId, player, 'hand');
      const matching = step.target
        ? hand.filter((card: any) => handCardMatchesDiscardTarget(card, step.target, ctx))
        : hand;
      if (matching.length === 0) continue;
      const result = discardSpecificCardsForPlayer(
        nextState,
        playerId,
        matching.map((card: any) => String(card?.id || '').trim()).filter(Boolean),
        bridgeOptions
      );
      if (!result.applied) {
        return {
          applied: false,
          message: `Skipped discard (failed to apply): ${step.raw}`,
          reason: 'failed_to_apply',
        };
      }
      nextState = result.state;
      log.push(...result.log);
      totalDiscarded += result.discardedCount;
      countByPlayer[playerId] = result.discardedCount;
      allDiscarded.push(...result.discardedCards);
      if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;
    }
    return withDiscardLedgerFlags(
      {
        applied: true,
        state: nextState,
        log,
        lastDiscardedCardCount: totalDiscarded,
        ...(players.length > 1 ? { lastMovedCountByPlayer: countByPlayer } : {}),
        lastDiscardedCards: allDiscarded,
        lastMovedCards: allDiscarded,
      },
      ledgerRecordedViaBridge
    );
  }

  if (/discard(?:s)? (?:your|their|his or her|that player's) hand/i.test(String(step.raw || ''))) {
    let nextState = state;
    const log: string[] = [];
    let totalDiscarded = 0;
    const allDiscarded: any[] = [];
    const countByPlayer: Record<string, number> = Object.fromEntries(players.map((id) => [id, 0]));
    let ledgerRecordedViaBridge = false;
    for (const playerId of players) {
      const player = nextState.players.find((entry) => entry.id === playerId) as any;
      const hand = readPlayerZoneCards(nextState, playerId, player, 'hand');
      if (hand.length === 0) continue;
      const result = discardSpecificCardsForPlayer(
        nextState,
        playerId,
        hand.map((card: any) => String(card?.id || '').trim()).filter(Boolean),
        bridgeOptions
      );
      if (!result.applied) {
        return {
          applied: false,
          message: `Skipped discard (failed to apply): ${step.raw}`,
          reason: 'failed_to_apply',
        };
      }
      nextState = result.state;
      log.push(...result.log);
      totalDiscarded += result.discardedCount;
      countByPlayer[playerId] = result.discardedCount;
      allDiscarded.push(...result.discardedCards);
      if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;
    }
    return withDiscardLedgerFlags(
      {
        applied: true,
        state: nextState,
        log,
        lastDiscardedCardCount: totalDiscarded,
        ...(players.length > 1 ? { lastMovedCountByPlayer: countByPlayer } : {}),
        lastDiscardedCards: allDiscarded,
        lastMovedCards: allDiscarded,
      },
      ledgerRecordedViaBridge
    );
  }

  const amount = resolveStepAmountForPlayer(
    state,
    ctx.controllerId,
    step.amount,
    ctx,
    players[0],
    { whereX: step.whereX },
  );
  if (amount === null) {
    return {
      applied: false,
      message: `Skipped discard (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  const amountRaw = String((step.amount as any)?.raw || '').trim().toLowerCase();
  if (
    (step.amount as any)?.kind === 'reference_amount' &&
    /card with that name/.test(amountRaw)
  ) {
    if (players.length !== 1) {
      return {
        applied: false,
        message: `Skipped discard (requires deterministic player binding): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    const chosenName = String(ctx.selectorContext?.chosenCardName || '').trim().toLowerCase();
    if (!chosenName) {
      return {
        applied: false,
        message: `Skipped discard (requires chosen card name): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    const player = state.players.find((p) => p.id === players[0]) as any;
    const hand = Array.isArray(player?.hand) ? player.hand : [];
    const nameMatches = hand.filter(
      (card: any) => String(card?.name || card?.card?.name || '').trim().toLowerCase() === chosenName
    );
    if (nameMatches.length === 0) {
      return {
        applied: false,
        message: `Skipped discard (no card with chosen name in hand): ${step.raw}`,
        reason: 'impossible_action',
        options: { persist: false },
      };
    }
    if (nameMatches.length === 1) {
      const result = discardSpecificCardsForPlayer(state, players[0], [
        String(nameMatches[0]?.id || '').trim(),
      ].filter(Boolean), bridgeOptions);
      if (!result.applied) {
        return {
          applied: false,
          message: `Skipped discard (chosen card unavailable): ${step.raw}`,
          reason: 'failed_to_apply',
          options: { persist: false },
        };
      }
      if (result.halted) {
        return withDiscardLedgerFlags({
          applied: true,
          state,
          log: [],
          lastDiscardedCardCount: 0,
          lastDiscardedCards: [],
        });
      }
      return withDiscardLedgerFlags({
        applied: true,
        state: result.state,
        log: result.log,
        lastDiscardedCardCount: result.discardedCount,
        lastGreatestDiscardedCardCount: result.discardedCount,
        lastDiscardedCards: result.discardedCards,
        lastMovedCards: result.discardedCards,
      }, result.ledgerRecordedViaBridge);
    }

    return {
      applied: false,
      message: `Skipped discard (requires chosen card binding): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  if (step.target) {
    if (players.length !== 1) {
      return {
        applied: false,
        message: `Skipped discard (requires deterministic player binding): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    let chosenIds = getNormalizedChosenIds(ctx);
    chosenIds = filterChosenHandCardIds(state, players[0], chosenIds);
    if (revealedHandChooserId(step, ctx)) {
      const revealedPlayer = state.players.find((p) => p.id === players[0]) as any;
      const revealedHand = Array.isArray(revealedPlayer?.hand) ? revealedPlayer.hand : [];
      const eligibleIds: string[] = revealedHand
        .filter((card: any) => handCardMatchesDiscardTarget(card, step.target, ctx))
        .map((card: any) => String(card?.id || '').trim())
        .filter(Boolean);
      if (eligibleIds.length === 0) {
        return withDiscardLedgerFlags({
          applied: true,
          state,
          log: [`${players[0]} reveals no card matching ${String((step.target as any)?.text || 'the choice')}: ${step.raw}`],
          lastDiscardedCardCount: 0,
          lastDiscardedCards: [],
          // Nothing was discarded, so a following "if you don't" still happens.
          count: 0,
        });
      }
      const eligible = new Set(eligibleIds);
      chosenIds = chosenIds.filter((id) => eligible.has(id));
      if (chosenIds.length === 0 && eligibleIds.length <= Math.max(0, amount | 0)) chosenIds = eligibleIds;
    }
    if (!revealedHandChooserId(step, ctx)) {
      const handOwner = state.players.find((player) => player.id === players[0]) as any;
      const ownedHand = Array.isArray(handOwner?.hand) ? handOwner.hand : [];
      const eligible = new Set(
        ownedHand
          .filter((card: any) => handCardMatchesDiscardTarget(card, step.target, ctx))
          .map((card: any) => String(card?.id || '').trim())
          .filter(Boolean),
      );
      chosenIds = chosenIds.filter((id) => eligible.has(id));
    }
    const targetText = String((step.target as any)?.text || '').trim().toLowerCase();
    if (
      chosenIds.length !== Math.max(0, amount | 0) &&
      /^(?:that card|it)$/.test(targetText)
    ) {
      const chosenName = String(ctx.selectorContext?.chosenCardName || '').trim().toLowerCase();
      if (chosenName) {
        const player = state.players.find((p) => p.id === players[0]) as any;
        const hand = Array.isArray(player?.hand) ? player.hand : [];
        const nameMatches = hand.filter(
          (card: any) => String(card?.name || card?.card?.name || '').trim().toLowerCase() === chosenName
        );
        if (nameMatches.length === 1) {
          chosenIds = [String(nameMatches[0]?.id || '').trim()].filter(Boolean);
        }
      }
      if (chosenIds.length !== Math.max(0, amount | 0)) {
        const revealedPool = [
          ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
          ...(Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : []),
        ];
        const owner = state.players.find((p) => p.id === players[0]) as any;
        const zoneHand = readPlayerZoneCards(state, players[0], owner, 'hand');
        const handIds = new Set(
          zoneHand.map((card: any) => String(card?.id || '').trim()).filter(Boolean),
        );
        const revealedIds = [...new Set(
          revealedPool
            .map((card: any) => String(card?.id || '').trim())
            .filter((id) => handIds.has(id)),
        )];
        const needed = Math.max(0, amount | 0);
        if (needed > 0 && revealedIds.length > 0 && revealedIds.length <= needed) {
          chosenIds = revealedIds.slice(0, needed);
        }
      }
    }
    if (chosenIds.length !== Math.max(0, amount | 0)) {
      return {
        applied: false,
        message: `Skipped discard (requires chosen card binding): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    const result = discardSpecificCardsForPlayer(state, players[0], chosenIds, bridgeOptions);
    if (!result.applied) {
      return {
        applied: false,
        message: `Skipped discard (chosen card unavailable): ${step.raw}`,
        reason: 'failed_to_apply',
        options: {
          persist: false,
          metadata: {
            missingCardIds: [...result.missingCardIds],
          },
        },
      };
    }
    if (result.halted) {
      return withDiscardLedgerFlags({
        applied: true,
        state,
        log: [],
        lastDiscardedCardCount: 0,
        lastDiscardedCards: [],
      });
    }

    return withDiscardLedgerFlags({
      applied: true,
      state: result.state,
      log: result.log,
      lastDiscardedCardCount: result.discardedCount,
      lastGreatestDiscardedCardCount: result.discardedCount,
      lastDiscardedCards: result.discardedCards,
      lastMovedCards: result.discardedCards,
    }, result.ledgerRecordedViaBridge);
  }

  let chosenIds = getNormalizedChosenIds(ctx);
  if (players.length === 1) {
    chosenIds = filterChosenHandCardIds(state, players[0], chosenIds);
  }
  if (chosenIds.length === Math.max(0, amount | 0)) {
    if (players.length !== 1) {
      return {
        applied: false,
        message: `Skipped discard (requires deterministic player binding): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }

    const result = discardSpecificCardsForPlayer(state, players[0], chosenIds, bridgeOptions);
    if (!result.applied) {
      return {
        applied: false,
        message: `Skipped discard (chosen card unavailable): ${step.raw}`,
        reason: 'failed_to_apply',
        options: {
          persist: false,
          metadata: {
            missingCardIds: [...result.missingCardIds],
          },
        },
      };
    }
    if (result.halted) {
      return withDiscardLedgerFlags({
        applied: true,
        state,
        log: [],
        lastDiscardedCardCount: 0,
        lastDiscardedCards: [],
      });
    }

    return withDiscardLedgerFlags({
      applied: true,
      state: result.state,
      log: result.log,
      lastDiscardedCardCount: result.discardedCount,
      lastGreatestDiscardedCardCount: result.discardedCount,
      lastDiscardedCards: result.discardedCards,
      lastMovedCards: result.discardedCards,
    }, result.ledgerRecordedViaBridge);
  }

  const wouldNeedChoice = players.some(playerId => {
    const player = state.players.find(p => p.id === playerId) as any;
    const handLength = Array.isArray(player?.hand) ? player.hand.length : 0;
    return handLength > Math.max(0, amount | 0);
  });

  if (wouldNeedChoice) {
    return {
      applied: false,
      message: `Skipped discard (requires player choice): ${step.raw}`,
      reason: 'player_choice_required',
      options: { classification: 'player_choice' },
    };
  }

  let nextState = state;
  const log: string[] = [];
  let totalDiscarded = 0;
  let greatestDiscarded = 0;
  const countByPlayer: Record<string, number> = Object.fromEntries(players.map((id) => [id, 0]));
  const discardedCards: any[] = [];
  let ledgerRecordedViaBridge = false;
  for (const playerId of players) {
    const result = discardCardsForPlayer(nextState, playerId, amount, bridgeOptions);
    if (result.halted) {
      return withDiscardLedgerFlags({
        applied: true,
        state: nextState,
        log,
        lastDiscardedCardCount: 0,
        lastDiscardedCards: [],
      });
    }
    nextState = result.state;
    const discardedCount = Math.max(0, Number(result.discardedCount) || 0);
    totalDiscarded += discardedCount;
    greatestDiscarded = Math.max(greatestDiscarded, discardedCount);
    countByPlayer[playerId] = discardedCount;
    if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;
    if (Array.isArray(result.discardedCards)) discardedCards.push(...result.discardedCards);
    log.push(...result.log);
  }

  return withDiscardLedgerFlags({
    applied: true,
    state: nextState,
    log,
    lastDiscardedCardCount: totalDiscarded,
    lastGreatestDiscardedCardCount: greatestDiscarded,
    ...(players.length > 1 ? { lastMovedCountByPlayer: countByPlayer } : {}),
    lastDiscardedCards: discardedCards,
    lastMovedCards: discardedCards,
  }, ledgerRecordedViaBridge);
}
