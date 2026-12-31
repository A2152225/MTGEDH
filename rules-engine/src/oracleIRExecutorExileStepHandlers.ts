import { resolveAnaphoricExilePermissionIds } from './oracleIRExecutorExilePermissionAnaphora';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import {
  applyImpulsePermissionMarkers,
  exileTopCardsForPlayer,
  getCardManaValue,
  getCardTypeLineLower,
  getCardTypesFromTypeLine,
  resolveReferencedSpellManaValue,
  getPlayableUntilTurnForImpulseDuration,
  impulseExileTopIsDiscoverCastOrHand,
  impulseExileTopRequiresChooseOne,
  normalizeOracleText,
  quantityToNumber,
  resolvePlayers,
  resolveUnknownExileUntilAmountForPlayer,
  putSpecificExiledCardsOnLibraryBottom,
  shouldReturnUncastExiledToBottom,
  shouldShuffleRestIntoLibrary,
  stampExiledCardsForDeferredChoice,
  splitExiledForShuffleRest,
  isCardExiledWithSource,
} from './oracleIRExecutorPlayerUtils';
import {
  detectFaceDownExileFromRaw,
  detectFlexibleImpulseManaSpending,
  stampFaceDownExileExamination,
} from './oracleIRExecutorImpulseExileFaceDown';
import { cardMatchesExileSelectorText } from './oracleIRExecutorZoneOps';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';
import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';
import type { ModifyPtRuntime } from './oracleIRExecutorModifyPtStepHandlers';
import type { PlayerZoneChangeBridgeContext } from './oracleIRExecutorCardZoneTransitionCommit';
import {
  omitBridgedStepCarryOver,
  usedOracleIrServerBridge,
} from './oracleIRStepLedgerRuntime';
import { collectExiledCardsLedgerFirst } from './oracleIRLedgerCardAccess';

type StepApplyResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly lastExiledCardCount: number;
  readonly lastExiledCards: readonly any[];
  readonly skipLedgerFlush?: boolean;
};

type StepSkipResult = {
  readonly applied: false;
  readonly message: string;
  readonly reason:
    | 'unsupported_player_selector'
    | 'unknown_amount'
    | 'missing_permission'
    | 'player_choice_required';
  readonly options?: {
    readonly classification?: 'ambiguous' | 'player_choice';
  };
};

export type ExileTopStepHandlerResult = StepApplyResult | StepSkipResult;

type ExilePermissionModifierApplyResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
};

type ExilePermissionModifierSkipResult = {
  readonly applied: false;
  readonly message: string;
  readonly reason: 'failed_to_apply';
  readonly options?: {
    readonly classification?: 'invalid_input';
    readonly persist?: boolean;
  };
};

export type ExilePermissionModifierResult =
  | ExilePermissionModifierApplyResult
  | ExilePermissionModifierSkipResult;

type GrantExilePermissionResult = ExilePermissionModifierResult;

function resolveDiscoverManaValueThreshold(
  amount: any,
  ctx: OracleIRExecutionContext,
  state: GameState,
  playerId: PlayerID,
): number | null {
  if (amount?.kind === 'until_nonland_mana_value_lte') {
    const value = Number(amount.value);
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null;
  }

  if (amount?.kind === 'object_stat') {
    const resolved = resolveOracleQuantity(state, playerId, amount, ctx);
    return resolved == null ? null : Math.max(0, Math.floor(resolved));
  }

  if (amount?.kind !== 'reference_amount' && amount?.kind !== 'unknown' && amount?.kind !== 'x') {
    return null;
  }

  const raw = normalizeOracleText(String((amount as any)?.raw || ''));
  if (amount?.kind === 'x' || /mana value x or less/i.test(raw) || /with that mana value or less/i.test(raw)) {
    const xValue = Number(ctx.xValue);
    if (Number.isFinite(xValue)) return Math.max(0, Math.floor(xValue));
    const fromSpell = resolveReferencedSpellManaValue(state, ctx);
    if (fromSpell != null) return fromSpell;
  }

  const creatureStatMatch = raw.match(/mana value that creature(?:'|’)?s (power|toughness) or less/i);
  if (creatureStatMatch) {
    const stat = String(creatureStatMatch[1] || '').toLowerCase() === 'power' ? 'power' : 'toughness';
    const resolved = resolveOracleQuantity(
      state,
      playerId,
      { kind: 'object_stat', subject: 'that_creature', stat },
      ctx,
    );
    return resolved == null ? null : Math.max(0, Math.floor(resolved));
  }

  if (/mana value (?:this|that) spell(?:'|’)?s mana value or less/i.test(raw)) {
    const fromSpell = resolveReferencedSpellManaValue(state, ctx);
    if (fromSpell != null) return fromSpell;
    const xValue = Number(ctx.xValue);
    if (Number.isFinite(xValue)) return Math.max(0, Math.floor(xValue));
  }

  return null;
}

function coerceDiscoverImpulseAmount(
  amount: any,
  ctx: OracleIRExecutionContext,
  state: GameState,
  playerId: PlayerID,
): any {
  if (amount?.kind === 'until_nonland_mana_value_lte') return amount;
  const threshold = resolveDiscoverManaValueThreshold(amount, ctx, state, playerId);
  if (threshold == null) return amount;
  return { kind: 'until_nonland_mana_value_lte', value: threshold };
}

function resolveExileCounts(
  state: GameState,
  players: readonly PlayerID[],
  amount: any,
  ctx: OracleIRExecutionContext,
  options?: { readonly rawHint?: string; readonly runtime?: ModifyPtRuntime }
): Map<PlayerID, number> | null {
  const exileCountByPlayer = new Map<PlayerID, number>();
  for (const playerId of players) {
    if (amount?.kind === 'x') {
      // null/undefined must not become 0. Number(null) is 0, which skipped
      // "where X is the number of opponents you attacked this turn".
      const announcedX = ctx.xValue;
      if (announcedX != null && Number.isFinite(Number(announcedX))) {
        exileCountByPlayer.set(playerId, Math.max(0, Math.floor(Number(announcedX))));
        continue;
      }
      const whereMatch = String(options?.rawHint || '').match(/\bwhere\s+x\s+is\s+(.+?)(?:[.!?]|$)/i);
      if (whereMatch) {
        const whereText = String(whereMatch[1] || '').trim().replace(/[.;:,]+$/g, '').trim();
        const fromReference = resolveOracleQuantity(
          state,
          String(ctx.controllerId || playerId) as PlayerID,
          { kind: 'reference_amount', raw: whereText },
          ctx,
          { runtime: options?.runtime },
        );
        if (fromReference !== null) {
          exileCountByPlayer.set(playerId, Math.max(0, fromReference));
          continue;
        }
        const evaluated = evaluateModifyPtWhereX(
          state,
          String(ctx.controllerId || playerId),
          `X is ${whereText}`,
          undefined,
          ctx,
          options?.runtime
        );
        if (evaluated !== null) {
          exileCountByPlayer.set(playerId, evaluated);
          continue;
        }
      }
      return null;
    }

    if (amount?.kind === 'until_nonland_mana_value_lte') {
      const player = state.players.find(p => p.id === playerId) as any;
      if (!player) return null;
      const library: any[] = Array.isArray(player.library) ? player.library : [];
      const threshold = Math.max(0, Number(amount.value) || 0);
      let resolvedCount = library.length;
      for (let index = 0; index < library.length; index += 1) {
        const typeLine = getCardTypeLineLower(library[index]);
        if (!typeLine) return null;
        if (typeLine.includes('land')) continue;
        const manaValue = getCardManaValue(library[index]);
        if (manaValue === null) {
          resolvedCount = index + 1;
          break;
        }
        if (manaValue <= threshold) {
          resolvedCount = index + 1;
          break;
        }
      }
      exileCountByPlayer.set(playerId, resolvedCount);
      continue;
    }

    if (amount?.kind === 'reference_amount') {
      const rawAmount = String(amount.raw || '').trim();
      const qtyController = String(ctx.controllerId || playerId);
      // "until you exile a ..." amounts are counted from the library, never from the stored reference amount.
      const fromReference = /^until\b/i.test(rawAmount)
        ? null
        : resolveOracleQuantity(state, qtyController as PlayerID, amount, ctx, { runtime: options?.runtime });
      if (fromReference !== null) {
        exileCountByPlayer.set(playerId, Math.max(0, fromReference));
        continue;
      }
      const evaluated = evaluateModifyPtWhereX(
        state,
        qtyController,
        /^x is /i.test(rawAmount) ? rawAmount : `X is ${rawAmount}`,
        undefined,
        ctx,
        options?.runtime,
      );
      if (evaluated !== null) {
        exileCountByPlayer.set(playerId, evaluated);
        continue;
      }
    }

    // "until they exile ..." is counted from the library, never from a prior reference amount (e.g. a die roll).
    const resolvedCount =
      resolveUnknownExileUntilAmountForPlayer(state, playerId, amount, ctx) ??
      quantityToNumber(amount, ctx);
    if (resolvedCount === null) return null;
    exileCountByPlayer.set(playerId, resolvedCount);
  }
  return exileCountByPlayer;
}

function buildExileTopBridgeOptions(
  ctx: OracleIRExecutionContext,
  stepKind: string,
): PlayerZoneChangeBridgeContext | undefined {
  if (!usedOracleIrServerBridge(ctx)) return undefined;
  return {
    ctx,
    stepIndex: Number(ctx.currentStepIndex),
    stepKind,
  };
}

function withExileTopLedgerFlags<T extends Record<string, unknown>>(
  result: T,
  ledgerRecordedViaBridge?: boolean,
): T & { skipLedgerFlush?: boolean } {
  return omitBridgedStepCarryOver(result, { ledgerRecordedViaBridge });
}

export function applyExileTopStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'exile_top' }>,
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime
): ExileTopStepHandlerResult {
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    return {
      applied: false,
      message: `Skipped exile top (unsupported player selector): ${step.raw}`,
      reason: 'unsupported_player_selector',
    };
  }

  const exileCountByPlayer = resolveExileCounts(state, players, step.amount, ctx, { rawHint: step.raw, runtime });
  if (!exileCountByPlayer) {
    return {
      applied: false,
      message: `Skipped exile top (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  let nextState = state;
  let totalExiled = 0;
  const exiledCardsThisStep: any[] = [];
  const log: string[] = [];
  let ledgerRecordedViaBridge = false;
  const bridgeOptions = buildExileTopBridgeOptions(ctx, step.kind);

  for (const playerId of players) {
    const amount = exileCountByPlayer.get(playerId) ?? 0;
    const result = exileTopCardsForPlayer(nextState, playerId, amount, bridgeOptions);
    if (result.halted) {
      return withExileTopLedgerFlags({
        applied: true,
        state: nextState,
        log,
        lastExiledCardCount: totalExiled,
        lastExiledCards: exiledCardsThisStep,
      }, ledgerRecordedViaBridge);
    }
    nextState = result.state;
    totalExiled += Math.max(0, result.exiled.length | 0);
    exiledCardsThisStep.push(...(result.exiled as any[]));
    log.push(...result.log);
    if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;
    if (detectFaceDownExileFromRaw(String(step.raw || ''))) {
      nextState = stampFaceDownExileExamination(nextState, playerId, result.exiled, {
        faceDown: true,
        examinerId: String(ctx.controllerId || ''),
        sourceId: String(ctx.sourceId || '').trim() || undefined,
      });
    }
  }

  return withExileTopLedgerFlags({
    applied: true,
    state: nextState,
    log,
    lastExiledCardCount: totalExiled,
    lastExiledCards: exiledCardsThisStep,
  }, ledgerRecordedViaBridge);
}

export function applyImpulseExileTopStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'impulse_exile_top' }>,
  ctx: OracleIRExecutionContext,
  runtime?: ModifyPtRuntime
): ExileTopStepHandlerResult {
  const whoKind = String((step.who as any)?.kind || '');
  const players = resolvePlayers(state, step.who, ctx);
  if (players.length === 0) {
    const opponentCount = (state.players || []).filter(
      (player: any) => String(player?.id || '').trim() !== String(ctx.controllerId || '').trim()
        && !player?.hasLeft
        && !player?.leftGame
        && !player?.conceded,
    ).length;
    const requiresChoice =
      (whoKind === 'target_opponent' || whoKind === 'target_player')
      && opponentCount > 1;
    return {
      applied: false,
      message: `Skipped impulse exile top (${requiresChoice ? 'targeting-dependent player' : 'unsupported player selector'}): ${step.raw}`,
      reason: requiresChoice ? 'player_choice_required' : 'unsupported_player_selector',
      options: requiresChoice ? { classification: 'player_choice' } : undefined,
    };
  }

  // resolvePlayers falls back to the only opponent for an unbound target_player / target_opponent,
  // which would exile from a library nobody targeted when multiple opponents exist. Whose library
  // is looked at is decided when the target is chosen, so defer instead of guessing.
  if (whoKind === 'target_player' || whoKind === 'target_opponent') {
    let boundTargetPlayerId = String(
      (ctx as any).targetPlayerId ||
        (ctx as any).targetOpponentId ||
        (ctx as any).thatPlayerId ||
        ctx.selectorContext?.targetPlayerId ||
        ctx.selectorContext?.targetOpponentId ||
        ctx.selectorContext?.thatPlayerId ||
        ''
    ).trim();
    if (!boundTargetPlayerId) {
      const chosenIds = Array.isArray(ctx.selectorContext?.chosenObjectIds)
        ? ctx.selectorContext!.chosenObjectIds
            .map((id) => String(id || '').trim())
            .filter(Boolean)
        : [];
      if (chosenIds.length === 1) boundTargetPlayerId = chosenIds[0];
    }
    if (!boundTargetPlayerId) {
      const targetSpellId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
      if (targetSpellId) {
        const stackItem = (state.stack || []).find(
          (item: any) => String(item?.id || '').trim() === targetSpellId
            || String(item?.card?.id || '').trim() === targetSpellId,
        ) as any;
        boundTargetPlayerId = String(stackItem?.controller || stackItem?.owner || '').trim();
      }
    }
    // Sole-opponent fallback from resolvePlayers is fine without an explicit binding.
    const opponentCount = (state.players || []).filter(
      (player: any) => String(player?.id || '').trim() !== String(ctx.controllerId || '').trim()
        && !player?.hasLeft
        && !player?.leftGame
        && !player?.conceded,
    ).length;
    // "that player's library" names an antecedent player (the damaged/triggering player), not a free target,
    // so the sole-opponent guess can pick the wrong library; it needs a bound player in every game size.
    const antecedentPlayerRef = /\bthat player(?:'|\u2019)s\b/i.test(String(step.raw || ''));
    if (!boundTargetPlayerId && (opponentCount > 1 || antecedentPlayerRef)) {
      return {
        applied: false,
        message: `Skipped impulse exile top (targeting-dependent player): ${step.raw}`,
        reason: 'player_choice_required',
        options: { classification: 'player_choice' },
      };
    }
  }

  const coercedAmount = coerceDiscoverImpulseAmount(step.amount, ctx, state, players[0] as PlayerID);
  const impulseStep = coercedAmount === step.amount ? step : { ...step, amount: coercedAmount };
  const exileCountByPlayer = resolveExileCounts(state, players, impulseStep.amount, ctx, { rawHint: step.raw, runtime });
  if (!exileCountByPlayer) {
    return {
      applied: false,
      message: `Skipped impulse exile top (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  const rawPermission = String(step.raw || '');
  const permission = (step.permission as 'play' | 'cast' | undefined)
    ?? (/\byou may play\b/i.test(rawPermission) ? 'play' : undefined)
    ?? (/\byou may cast\b/i.test(rawPermission) ? 'cast' : undefined);
  if (!permission) {
    return {
      applied: false,
      message: `Skipped impulse exile top (missing permission): ${step.raw}`,
      reason: 'missing_permission',
    };
  }

  const impulseUntilFor = (referencedPlayerId: string) => getPlayableUntilTurnForImpulseDuration(state, step.duration, {
    raw: String(step.raw || ''),
    nextTurnPlayerId: referencedPlayerId,
  });
  const condition = step.condition;
  const exiledBy = ctx.sourceName;
  const returnUncastToBottom = shouldReturnUncastExiledToBottom(impulseStep as any);
  const shuffleRestIntoLibrary = shouldShuffleRestIntoLibrary(impulseStep as any);
  const requiresChooseOne = impulseExileTopRequiresChooseOne(impulseStep);
  const spendManaAsThoughAnyType = detectFlexibleImpulseManaSpending(String(step.raw || ''));
  const permissionRecipientForWho = (libraryOwnerId: PlayerID): PlayerID => {
    const raw = String(step.raw || '');
    const whoKind = String((step.who as any)?.kind || '').trim();
    if (/\byou may (?:play|cast)\b/i.test(raw)) {
      return String(ctx.controllerId || libraryOwnerId) as PlayerID;
    }
    if (
      /\b(?:look at|looks at)\b/i.test(raw)
      && /\b(?:that player|that opponent|target (?:player|opponent))'s library\b/i.test(raw)
      && /\b(?:you|they) may (?:play|cast)\b/i.test(raw)
    ) {
      return String(ctx.controllerId || libraryOwnerId) as PlayerID;
    }
    if (whoKind === 'each_player' || whoKind === 'each_opponent') {
      return String(ctx.controllerId || libraryOwnerId) as PlayerID;
    }
    return libraryOwnerId;
  };

  let nextState = state;
  let totalExiled = 0;
  const exiledCardsThisStep: any[] = [];
  const log: string[] = [];
  let ledgerRecordedViaBridge = false;
  const bridgeOptions = buildExileTopBridgeOptions(ctx, step.kind);

  for (const playerId of players) {
    const amount = exileCountByPlayer.get(playerId) ?? 0;
    const result = exileTopCardsForPlayer(nextState, playerId, amount, bridgeOptions);
    if (result.halted) {
      return withExileTopLedgerFlags({
        applied: true,
        state: nextState,
        log,
        lastExiledCardCount: totalExiled,
        lastExiledCards: exiledCardsThisStep,
      }, ledgerRecordedViaBridge);
    }
    nextState = result.state;
    totalExiled += Math.max(0, result.exiled.length | 0);
    log.push(...result.log);
    if (result.ledgerRecordedViaBridge) ledgerRecordedViaBridge = true;

    let keptExiled = result.exiled as any[];
    if (shuffleRestIntoLibrary && result.exiled.length > 0) {
      const split = splitExiledForShuffleRest(impulseStep as any, result.exiled);
      if (split.returnToLibrary.length > 0) {
        const shuffledRestResult = putSpecificExiledCardsOnLibraryBottom(nextState, playerId, split.returnToLibrary);
        nextState = shuffledRestResult.state;
        log.push(...shuffledRestResult.log);
      }
      keptExiled = [...split.keepExiled];
    }

    if (!requiresChooseOne || keptExiled.length <= 1) {
      const originalSpellIds = collectOriginalStackSpellIds(nextState, ctx);
      const markerCards = keptExiled.filter((card) => {
        const id = String((card as any)?.id ?? (card as any)?.cardId ?? '').trim();
        return id && !originalSpellIds.has(id);
      });
      const markerResult = applyImpulsePermissionMarkers(nextState, playerId, markerCards, {
        permission,
        playableUntilTurn: impulseUntilFor(String(playerId)),
        condition,
        exiledBy,
        permissionRecipient: permissionRecipientForWho(playerId),
        ...(spendManaAsThoughAnyType ? { spendManaAsThoughAnyType: true } : {}),
        ...(impulseExileTopIsDiscoverCastOrHand(impulseStep)
          || String(impulseStep.duration || '') === 'during_resolution'
          ? { withoutPayingManaCost: true }
          : {}),
      });
      nextState = markerResult.state;
      if (markerResult.granted > 0) {
        log.push(`${permissionRecipientForWho(playerId)} may ${permission === 'play' ? 'play' : 'cast'} ${markerResult.granted} exiled card(s)`);
      }
    } else {
      nextState = stampExiledCardsForDeferredChoice(nextState, playerId, keptExiled, String(exiledBy || '').trim());
    }

    if (detectFaceDownExileFromRaw(String(step.raw || ''))) {
      nextState = stampFaceDownExileExamination(nextState, playerId, keptExiled, {
        faceDown: true,
        examinerId: String(ctx.controllerId || permissionRecipientForWho(playerId) || ''),
        sourceId: String(ctx.sourceId || '').trim() || undefined,
      });
    }

    if (returnUncastToBottom && result.exiled.length > 0) {
      // Keep the until-hit card in exile so during-resolution "you may cast that card" can prompt.
      // Non-hit exiles go to the bottom now; the hit bottoms on decline (or after cast fails).
      const untilHit =
        shareTypeUntilHitCardStillInExile(impulseStep, keptExiled, ctx)
        || untilInstantOrSorceryHitCardStillInExile(impulseStep, keptExiled);
      const cardsToBottom = untilHit
        ? keptExiled.filter((card) => {
            const id = String((card as any)?.id ?? (card as any)?.cardId ?? '').trim();
            const hitId = String((untilHit as any)?.id ?? (untilHit as any)?.cardId ?? '').trim();
            return id && hitId && id !== hitId;
          })
        : result.exiled;
      if (cardsToBottom.length > 0) {
        const bottomResult = putSpecificExiledCardsOnLibraryBottom(nextState, playerId, cardsToBottom);
        nextState = bottomResult.state;
        log.push(...bottomResult.log);
      }
    }

    exiledCardsThisStep.push(...keptExiled);
  }

  return withExileTopLedgerFlags({
    applied: true,
    state: nextState,
    log,
    lastExiledCardCount: totalExiled,
    lastExiledCards: exiledCardsThisStep,
  }, ledgerRecordedViaBridge);
}

function untilInstantOrSorceryHitCardStillInExile(
  step: { readonly amount?: unknown },
  keptExiled: readonly any[],
): any | null {
  const amountRaw = normalizeOracleText(String(
    step?.amount && typeof step.amount === 'object' && step.amount !== null && 'raw' in step.amount
      ? (step.amount as { raw?: string }).raw
      : '',
  ));
  if (
    amountRaw !== 'until they exile an instant or sorcery card'
    && amountRaw !== 'until you exile an instant or sorcery card'
  ) {
    return null;
  }
  const last = keptExiled.length > 0 ? keptExiled[keptExiled.length - 1] : null;
  if (!last) return null;
  const typeLine = getCardTypeLineLower(last);
  if (!typeLine.includes('instant') && !typeLine.includes('sorcery')) return null;
  return last;
}

function shareTypeUntilHitCardStillInExile(
  step: { readonly amount?: unknown },
  keptExiled: readonly any[],
  ctx?: OracleIRExecutionContext,
): any | null {
  const amountRaw = normalizeOracleText(String(
    step?.amount && typeof step.amount === 'object' && step.amount !== null && 'raw' in step.amount
      ? (step.amount as { raw?: string }).raw
      : '',
  ));
  if (!/shares a card type with it/.test(amountRaw)) return null;
  const last = keptExiled.length > 0 ? keptExiled[keptExiled.length - 1] : null;
  if (!last) return null;
  const lastTypes = new Set(
    (getCardTypesFromTypeLine(last) || []).map((type) => String(type || '').toLowerCase()).filter(Boolean),
  );
  if (lastTypes.size === 0) return null;

  const hinted = new Set(
    (Array.isArray(ctx?.referenceSpellTypes) ? ctx.referenceSpellTypes : [])
      .map((type) => String(type || '').toLowerCase())
      .filter(Boolean),
  );
  const antecedentTypes = new Set<string>();
  for (const card of [
    ...(Array.isArray(ctx?.lastExiledCards) ? ctx.lastExiledCards : []),
    ...(Array.isArray(ctx?.lastMovedCards) ? ctx.lastMovedCards : []),
  ]) {
    for (const type of getCardTypesFromTypeLine(card) || []) {
      const normalized = String(type || '').toLowerCase();
      if (normalized) antecedentTypes.add(normalized);
    }
  }
  const referenceTypes = hinted.size > 0 ? hinted : antecedentTypes;
  if (referenceTypes.size === 0) return null;
  for (const type of lastTypes) {
    if (referenceTypes.has(type)) return last;
  }
  return null;
}

function collectOriginalStackSpellIds(
  state: GameState,
  ctx?: OracleIRExecutionContext,
): Set<string> {
  const ids = new Set<string>();
  const targetSpellId = String(ctx?.targetSpellId || ctx?.selectorContext?.targetSpellId || '').trim();
  if (targetSpellId) ids.add(targetSpellId);

  const consider = (card: any) => {
    const id = String(card?.id || '').trim();
    const cardId = String(card?.card?.id || '').trim();
    const fromStack = String(card?.copiedFromStackItemId || card?.stackItemId || '').trim();
    if (!targetSpellId) return;
    if (id === targetSpellId || cardId === targetSpellId || fromStack === targetSpellId) {
      if (id) ids.add(id);
      if (cardId) ids.add(cardId);
      if (fromStack) ids.add(fromStack);
    }
  };

  const stack = Array.isArray((state as any)?.stack) ? ((state as any).stack as any[]) : [];
  for (const entry of stack) consider(entry?.card || entry);
  for (const player of state.players || []) {
    for (const card of Array.isArray((player as any)?.exile) ? (player as any).exile : []) consider(card);
  }
  return ids;
}

function restrictSingularThatCardPermissionCards(
  step: { readonly raw?: string },
  lastExiledCards: readonly any[],
  originalSpellIds: Set<string>,
): readonly any[] {
  const raw = normalizeOracleText(String(step.raw || ''));
  const singularThatCard = /\bthat card\b/.test(raw) && !/\bthose cards\b/.test(raw) && !/\bthe exiled cards\b/.test(raw);
  if (!singularThatCard) {
    return lastExiledCards.filter((card) => {
      const id = String((card as any)?.id ?? (card as any)?.cardId ?? '').trim();
      return id && !originalSpellIds.has(id);
    });
  }
  for (let index = lastExiledCards.length - 1; index >= 0; index -= 1) {
    const card = lastExiledCards[index];
    const id = String((card as any)?.id ?? (card as any)?.cardId ?? '').trim();
    if (id && !originalSpellIds.has(id)) return [card];
  }
  return [];
}

export function applyModifyExilePermissionsStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'modify_exile_permissions' }>,
  runtime: {
    readonly lastExiledCards?: readonly any[];
  },
  ctx?: OracleIRExecutionContext
): ExilePermissionModifierResult {
  const lastExiledCards = ctx
    ? collectExiledCardsLedgerFirst(ctx, runtime)
    : (Array.isArray(runtime.lastExiledCards) ? runtime.lastExiledCards : []);
  const originalSpellIds = collectOriginalStackSpellIds(state, ctx);
  const permissionCards = restrictSingularThatCardPermissionCards(
    step,
    lastExiledCards,
    originalSpellIds,
  );
  const exiledIds = new Set(
    permissionCards
      .map(card => String((card as any)?.id ?? (card as any)?.cardId ?? '').trim())
      .filter(Boolean)
  );

  if (step.scope !== 'last_exiled_cards') {
    return {
      applied: false,
      message: `Skipped exile permission modifier (no exiled cards in context): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  if (exiledIds.size === 0) {
    // Discover with no legal hit exiles the whole library and bottoms it again, so "you may cast that
    // card" has no referent. The clause still resolved; reporting a gap here would send the server
    // back to the legacy path for an effect that finished correctly.
    return {
      applied: true,
      state,
      log: [`No exiled cards to grant permissions for: ${step.raw}`],
    };
  }

  let changed = 0;
  const patchExileCard = (card: any): any => {
    const id = String(card?.id ?? card?.cardId ?? '').trim();
    if (!id || !exiledIds.has(id)) return card;
    changed += 1;
    return {
      ...card,
      ...(step.withoutPayingManaCost ? { withoutPayingManaCost: true, castWithoutPayingManaCost: true } : {}),
    };
  };

  const updatedPlayers = (state.players || []).map((player: any) => {
    const exile = Array.isArray(player?.exile) ? player.exile : [];
    if (exile.length === 0) return player;

    let playerChanged = false;
    const updatedExile = exile.map((card: any) => {
      const nextCard = patchExileCard(card);
      if (nextCard !== card) playerChanged = true;
      return nextCard;
    });

    return playerChanged ? ({ ...player, exile: updatedExile } as any) : player;
  });

  const stateAny: any = { ...(state as any), players: updatedPlayers as any };
  const zones = stateAny.zones && typeof stateAny.zones === 'object' ? { ...stateAny.zones } : {};
  let zonesChanged = false;
  for (const zoneOwnerId of Object.keys(zones)) {
    const exile = Array.isArray(zones[zoneOwnerId]?.exile) ? zones[zoneOwnerId].exile : [];
    if (exile.length === 0) continue;
    let zoneChanged = false;
    const updatedExile = exile.map((card: any) => {
      const nextCard = patchExileCard(card);
      if (nextCard !== card) zoneChanged = true;
      return nextCard;
    });
    if (zoneChanged) {
      zonesChanged = true;
      zones[zoneOwnerId] = {
        ...zones[zoneOwnerId],
        exile: updatedExile,
      };
    }
  }
  if (zonesChanged) {
    stateAny.zones = zones;
  }

  return {
    applied: true,
    state: stateAny as GameState,
    log:
      changed > 0
        ? [`Updated exile permissions for ${changed} exiled card(s)`]
        : [`Updated no exile permissions: ${step.raw}`],
  };
}

function matchesGrantedExileSelector(card: any, what: any): boolean {
  const selectorText = String(what?.text || what?.raw || '').trim();
  return cardMatchesExileSelectorText(card, selectorText);
}

export function applyGrantExilePermissionStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'grant_exile_permission' }>,
  ctx: OracleIRExecutionContext
): GrantExilePermissionResult {
  const grantedPlayers = resolvePlayers(state, step.who, ctx);
  const sourceRef = String(ctx.sourceId || ctx.sourceName || '').trim();
  const sourceId = String(ctx.sourceId || '').trim();
  const selectorText = String((step.what as any)?.text || (step.what as any)?.raw || '').trim().toLowerCase();
  const anaphoricIds = resolveAnaphoricExilePermissionIds(selectorText, ctx, state);
  const selfSelector = !anaphoricIds && /^(?:this card|this spell|this permanent|this creature|it)$/.test(selectorText);

  if (grantedPlayers.length === 0 || (step.linkedToSource && !sourceRef)) {
    return {
      applied: false,
      message: `Skipped exile permission grant (missing source/player): ${step.raw}`,
      reason: 'failed_to_apply',
      options: { classification: 'invalid_input', persist: false },
    };
  }

  const playableUntilTurn = getPlayableUntilTurnForImpulseDuration(state, step.duration);
  const stateAny: any = state as any;
  stateAny.playableFromExile = stateAny.playableFromExile || {};

  let granted = 0;
  const updatedPlayers = (state.players || []).map((player: any) => {
    const exile = Array.isArray(player?.exile) ? player.exile : [];
    if (exile.length === 0) return player;

    let playerChanged = false;
    const updatedExile = exile.map((card: any) => {
      const cardId = String(card?.id ?? card?.cardId ?? '').trim();
      if (step.linkedToSource) {
        if (!isCardExiledWithSource(card, sourceRef)) return card;
        if (!matchesGrantedExileSelector(card, step.what)) return card;
      } else if (selfSelector) {
        if (!sourceId || cardId !== sourceId) return card;
      } else if (anaphoricIds) {
        if (!anaphoricIds.has(cardId)) return card;
      } else if (!matchesGrantedExileSelector(card, step.what)) {
        return card;
      }

      const matchingGrantedPlayerId = grantedPlayers.find(playerId => {
        if (step.ownedByWho === 'granted_player') {
          const ownerId = String(card?.ownerId || card?.owner || card?.card?.ownerId || card?.card?.owner || player?.id || '').trim();
          return ownerId === String(playerId || '').trim();
        }
        return true;
      });
      if (!matchingGrantedPlayerId) return card;

      const id = cardId;
      if (!id) return card;

      stateAny.playableFromExile[matchingGrantedPlayerId] = stateAny.playableFromExile[matchingGrantedPlayerId] || {};
      stateAny.playableFromExile[matchingGrantedPlayerId][id] = playableUntilTurn ?? Number.MAX_SAFE_INTEGER;
      granted += 1;
      playerChanged = true;
      return {
        ...card,
        canBePlayedBy: matchingGrantedPlayerId,
        playableUntilTurn: playableUntilTurn ?? Number.MAX_SAFE_INTEGER,
        ...(step.withoutPayingManaCost ? { withoutPayingManaCost: true } : {}),
        ...(step.castedPermanentEntersWithCounters
          ? { entersBattlefieldWithCounters: { ...step.castedPermanentEntersWithCounters } }
          : {}),
      };
    });

    return playerChanged ? ({ ...player, exile: updatedExile } as any) : player;
  });

  return {
    applied: true,
    state: { ...(stateAny as any), players: updatedPlayers as any } as any,
    log:
      granted > 0
        ? [`Granted exile permission for ${granted} linked exiled card(s)`]
        : [`Granted no exile permissions: ${step.raw}`],
  };
}
