import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getSourceLastKnownPermanent } from './oracleIRExecutorSourceLastKnown';
import { collectMostRecentLedgerCards } from './oracleIRLedgerCardAccess';
import { createDamageSourceFromPermanent } from './damageProcessing';
import {
  previewPreventedDamage,
  registerDamageCantBePreventedThisTurn,
} from './oracleIRDamagePrevention';
import {
  trySpecialDealDamageStep,
  type SpecialTargetStepResult,
} from './oracleIRExecutorSpecialTargetHandlers';
import { tryApplyFightDealDamageStep } from './oracleIRExecutorFightStep';
import {
  normalizeRepeatedEachAllInList,
  parseDeterministicMixedDamageTarget,
  parseSimpleBattlefieldSelector,
} from './oracleIRExecutorBattlefieldParser';
import { permanentMatchesSelector } from './oracleIRExecutorBattlefieldOps';
import { resolveSingleCreatureTargetId } from './oracleIRExecutorCreatureStepUtils';
import {
  addDamageToPermanentLikeCreatureFromSource,
  getExcessDamageToPermanent,
  hasExecutorClass,
  removeDefenseCountersFromBattle,
  removeLoyaltyFromPlaneswalker,
} from './oracleIRExecutorPermanentUtils';
import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';
import { adjustLife, adjustPlayerCounter, getCardManaValue, getCardTypeLineLower, quantityToNumber, resolvePlayers, resolvePlayersFromDamageTarget } from './oracleIRExecutorPlayerUtils';
import { resolveBridgedDamageAmount } from './oracleIRExecutorBridgedDamageAmount';
import { tryApplyPreparedDamageStep } from './oracleIRExecutorConditionalSpellDamage';
import { resolveSinglePermanentDamageTargetId } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePermanentTarget';
import { findSourceObject } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePreventionLookups';
import type { PreventDamageStepHandlerResult } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamagePreventionStepTypes';
import { resolveControlledPermanentCountDamageAmount } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorDamageControlledCountAmount';
import { tryApplyForEachPlayerAndTheirCreaturesDamage } from './oracleIRExecutorDamageMassRecipientFallback';
import { pronounDamageSourceId } from './oracleIRExecutorDamagePronounSource';
import { resolveDamageTargetFallback } from './oracleIRExecutorDamageExtendedTargetFallback';
import { parseDamageBattlefieldSelector } from './oracleIRExecutorDamageFilteredMassRecipients';
import { tryApplyEachPermanentDealsToItsSubject } from './oracleIRExecutorDamageEachToItsSubject';
import { isSingleTargetDamagePhrase, tryApplyCompoundOrDividedDamage } from './oracleIRExecutorDamageBoundTargetFallback';
import { permanentIsExcludedAntecedentCreature } from './oracleIRSelectorExclusionQualifier';
import { applyPreventDamageStep as applyBasePreventDamageStep } from './oracleIRExecutorDamageStepHandlers-handlers/oracleIRExecutorPreventDamageStep';
import { tryApplyPreventDamageExtensions } from './oracleIRExecutorPreventDamageExtensions';
import { prepareDamageTargetWithTrailingCondition, tryApplyMisparsedDamageGrant } from './oracleIRExecutorDamageMisparsedGrantAndTrailingCondition';
import {
  type DamageRuntime,
  dedupeReferencedCards,
  mergeGrantedAbilityNames,
  permanentTypeLineContains,
  readFiniteCardStat,
  readGrantedAbilityNames,
  readObjectStat,
  resolveDamageAmountBoundPlayerId,
  resolveDamageAmountSourceObjects,
  resolveReferenceDamageAmountFromState,
  withDamageAmountTargetPlayer,
} from './oracleIRExecutorDamageAmountHelpers';
export type { PreventDamageStepHandlerResult };

type StepApplyResult = {
  readonly applied: true;
  readonly state: GameState;
  readonly log: readonly string[];
  readonly count?: number;
  readonly excessDamageDealtThisWay: number;
  readonly lastDamagedBattlefieldPermanentIds?: readonly string[];
};

type StepSkipResult = {
  readonly applied: false;
  readonly message: string;
  readonly reason:
    | 'unknown_amount'
    | 'unsupported_target'
    | 'unsupported_permanent_types'
    | 'no_deterministic_target'
    | 'player_choice_required'
    | 'impossible_action';
  readonly options?: {
    readonly classification?: 'unsupported' | 'ambiguous' | 'player_choice' | 'invalid_input';
    readonly persist?: boolean;
    readonly metadata?: Record<string, string | number | boolean | null | readonly string[]>;
  };
};

export type DamageStepHandlerResult = StepApplyResult | StepSkipResult;

function normalizeSpecialDamageResult(result: SpecialTargetStepResult): DamageStepHandlerResult {
  if (result.applied === false) return result;
  return {
    ...result,
    excessDamageDealtThisWay: 0,
  };
}


type DamageSourceKeywords = {
  readonly controllerId: PlayerID | null;
  readonly hasInfect: boolean;
  readonly hasWither: boolean;
  readonly hasLifelink: boolean;
  readonly hasDeathtouch: boolean;
};

function resolveDamageAmount(
  state: GameState,
  amount: Extract<OracleEffectStep, { kind: 'deal_damage' }>['amount'],
  source: Extract<OracleEffectStep, { kind: 'deal_damage' }>['source'],
  ctx: OracleIRExecutionContext,
  runtime?: DamageRuntime,
  whereX?: Extract<OracleEffectStep, { kind: 'deal_damage' }>['whereX']
): number | null {
  if (amount.kind === 'reference_amount' && String(amount.raw || '').trim().toLowerCase() === 'the number of cards in your hand') {
    const liveHand = resolveReferenceDamageAmountFromState(state, amount, ctx);
    if (liveHand !== null) return liveHand;
  }
  const fromOracle = resolveOracleQuantity(state, ctx.controllerId, amount, ctx, {
    whereX,
    runtime: runtime as any,
  });
  if (fromOracle !== null) return fromOracle;

  const numericAmount = quantityToNumber(amount, ctx);
  if (numericAmount !== null) return numericAmount;
  const stateReferenceAmount = resolveReferenceDamageAmountFromState(state, amount, ctx);
  if (stateReferenceAmount !== null) return stateReferenceAmount;
  if (amount.kind === 'reference_amount') {
    const runtimeAmount = Number(
      runtime?.lastReferenceAmount ?? (ctx as { lastReferenceAmount?: number }).lastReferenceAmount ?? ctx.referenceAmount ?? (ctx as any).countersRemovedThisWay,
    );
    return Number.isFinite(runtimeAmount) ? Math.max(0, runtimeAmount) : null;
  }
  if (amount.kind === 'object_stat') {
    const sourceObjects =
      amount.subject === 'the_sacrificed_creature'
        ? (Array.isArray(runtime?.lastSacrificedPermanents) && runtime.lastSacrificedPermanents.length > 0
            ? [...runtime.lastSacrificedPermanents]
            : Array.isArray((ctx as any).lastSacrificedPermanents) ? [...(ctx as any).lastSacrificedPermanents] : [])
        :
      amount.subject === 'that_card' || amount.subject === 'that_creature' || amount.subject === 'that_spell'
        ? dedupeReferencedCards([
            ...(Array.isArray(runtime?.lastMovedCards) ? [...runtime.lastMovedCards] : []),
            ...(Array.isArray(runtime?.lastDiscardedCards) ? [...runtime.lastDiscardedCards] : []),
            ...(Array.isArray(runtime?.lastExiledCards) ? [...runtime.lastExiledCards] : []),
            ...(Array.isArray((ctx as any).lastMovedCards) ? [...(ctx as any).lastMovedCards] : []),
          ])
        : resolveDamageAmountSourceObjects(state, source, ctx, runtime);
    if (sourceObjects.length === 0 && amount.subject === 'that_spell') {
      const spellId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
      const stackItem = ((state as any).stack || []).find((entry: any) => String(entry?.id || '').trim() === spellId)
        || ((state as any).stack || []).find((entry: any) => String(entry?.type || '').trim() === 'spell');
      const card = (stackItem as any)?.card || stackItem;
      if (card) {
        const power = readObjectStat(card, amount.stat);
        if (power !== null) return power;
        const manaValue = getCardManaValue(card);
        return manaValue === null ? 0 : manaValue;
      }
      return 0;
    }
    if (sourceObjects.length === 0) return null;

    const values = sourceObjects
      .map((entry) => readObjectStat(entry, amount.stat))
      .filter((entry): entry is number => entry !== null);
    if (values.length === 0) {
      if (amount.subject === 'that_spell') {
        const manaValue = getCardManaValue(sourceObjects[0]);
        return manaValue === null ? 0 : manaValue;
      }
      return null;
    }
    const multiplier = Number.isFinite(Number((amount as any).multiplier)) ? Math.max(0, Number((amount as any).multiplier)) : 1;
    return values.reduce((sum, value) => sum + value, 0) * multiplier;
  }
  if (amount.kind !== 'unknown') return null;

  const raw = String(amount.raw || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
  if (!raw) return null;

  if (raw === 'triple that' || raw === 'triple that much') {
    const ref = Number(runtime?.lastReferenceAmount ?? (ctx as any).lastReferenceAmount ?? ctx.referenceAmount);
    return Number.isFinite(ref) ? Math.max(0, ref * 3) : null;
  }
  if (raw === 'twice that much' || raw === 'twice that') {
    const ref = Number(runtime?.lastReferenceAmount ?? (ctx as any).lastReferenceAmount ?? ctx.referenceAmount);
    return Number.isFinite(ref) ? Math.max(0, ref * 2) : null;
  }
  if (/(?:that spell's|the spell's) power/.test(raw)) {
    const spellId = String(ctx.targetSpellId || ctx.selectorContext?.targetSpellId || '').trim();
    const stackItem = ((state as any).stack || []).find((entry: any) => String(entry?.id || '').trim() === spellId)
      || ((state as any).stack || []).find((entry: any) => String(entry?.type || '').trim() === 'spell');
    const moved = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
    ];
    const card = (stackItem as any)?.card || stackItem || moved[moved.length - 1];
    const power = readFiniteCardStat((card as any)?.power ?? (card as any)?.card?.power);
    if (power !== null) return power;
    const manaValue = getCardManaValue(card);
    return manaValue === null ? 0 : manaValue;
  }
  if (/for each card put into your hand this way/.test(raw)) {
    const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
    const ctxMoved = Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : [];
    const cards = moved.length > 0 ? moved : ctxMoved;
    return Math.max(0, cards.length);
  }
  const voteMatch = raw.match(/for each (\w+) vote/);
  if (voteMatch) {
    const choice = String(voteMatch[1] || '').trim().toLowerCase();
    const fromCtx = Number((ctx as any)?.voteChoiceCounts?.[choice] ?? (ctx as any)?.lastVoteResults?.[choice]);
    const fromState = Number((state as any)?.lastVoteResults?.[choice] ?? (state as any)?.voteResults?.[choice]);
    const count = Number.isFinite(fromCtx) ? fromCtx : fromState;
    const perVote = raw.match(/^(\d+)\b/) ? Number(raw.match(/^(\d+)/)?.[1]) : 1;
    const votes = Number.isFinite(count) ? Math.max(0, count) : 0;
    return Math.max(0, (Number.isFinite(perVote) ? perVote : 1) * votes);
  }

  const moved = [
    ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime.lastDiscardedCards : []),
    ...(Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards : []),
  ];
  if (moved.length === 1 && /^(?:its|that card's|that creature's) mana value$/.test(raw)) {
    const manaValue = getCardManaValue(moved[0]);
    return manaValue === null ? null : manaValue;
  }
  if (/^(?:its|that card's|that creature's|this permanent's|this creature's) power$/.test(raw)) {
    const sourceObjects = resolveDamageAmountSourceObjects(state, source, ctx, runtime);
    if (sourceObjects.length >= 1) {
      const power = readFiniteCardStat(
        (sourceObjects[0] as any)?.power ?? (sourceObjects[0] as any)?.card?.power
      );
      if (power !== null) return power;
    }
  }
  if (/^the creature's power$/.test(raw)) {
    const creatureId = String(
      ctx.targetCreatureId ||
        ctx.selectorContext?.targetCreatureId ||
        ctx.selectorContext?.combatOpponentCreatureId ||
        ''
    ).trim();
    if (creatureId) {
      const creature = (state.battlefield || []).find(
        (entry: any) => String(entry?.id || '').trim() === creatureId
      );
      const power = readFiniteCardStat((creature as any)?.power ?? (creature as any)?.card?.power);
      if (power !== null) return power;
    }
  }
  if (moved.length === 1 && /^(?:its|that card's|that creature's) power$/.test(raw)) {
    return readFiniteCardStat((moved[0] as any)?.power ?? (moved[0] as any)?.card?.power);
  }
  if (moved.length === 1 && /^(?:its|that card's|that creature's) toughness$/.test(raw)) {
    return readFiniteCardStat((moved[0] as any)?.toughness ?? (moved[0] as any)?.card?.toughness);
  }
  if (/^the number of (?:permanents|creatures|myr) tapped this way$/.test(raw)) {
    const tapped = Number(runtime?.lastTappedMatchingPermanentCount ?? 0);
    return Number.isFinite(tapped) ? Math.max(0, tapped) : 0;
  }

  return null;
}

function resolveDamageSourceKeywords(
  state: GameState,
  ctx: OracleIRExecutionContext
): DamageSourceKeywords | null {
  const sourceId = String(ctx.sourceId || '').trim();
  const liveObject = sourceId ? findSourceObject(state, sourceId) : null;
  const mergedGranted = mergeGrantedAbilityNames(
    (liveObject as any)?.grantedAbilities,
    ctx.sourceGrantedAbilities,
  );

  let sourceObject = liveObject && typeof liveObject === 'object' ? liveObject : null;
  if (sourceObject && mergedGranted.length > 0) {
    sourceObject = { ...(sourceObject as any), grantedAbilities: mergedGranted };
  } else if (!sourceObject && (mergedGranted.length > 0 || sourceId)) {
    // Instant/sorcery resolve pops the stack item before IR damage. Keywords
    // granted to "that spell" (Judith) must still apply from the snapshot.
    sourceObject = {
      id: sourceId,
      controller: ctx.controllerId,
      grantedAbilities: mergedGranted,
      card: {
        name: ctx.sourceName || '',
        oracle_text: '',
        type_line: '',
      },
    };
  }

  if (!sourceObject || typeof sourceObject !== 'object') return null;

  const controllerId = String((sourceObject as any)?.controller || ctx.controllerId || '').trim() || null;
  const permanentLike = sourceObject as any;
  if (permanentLike?.card || permanentLike?.type_line || permanentLike?.cardType) {
    const source = createDamageSourceFromPermanent(permanentLike as any);
    return {
      controllerId: source.controllerId || controllerId,
      hasInfect: Boolean(source.hasInfect),
      hasWither: Boolean(source.hasWither),
      hasLifelink: Boolean(source.hasLifelink),
      hasDeathtouch: Boolean(source.hasDeathtouch),
    };
  }

  return {
    controllerId,
    hasInfect: false,
    hasWither: false,
    hasLifelink: false,
    hasDeathtouch: false,
  };
}

function addMinusCountersToPermanentLikeCreatureFromSource(
  perm: any,
  amount: number,
  sourcePermanentId?: string
): any {
  const n = Math.max(0, amount | 0);
  if (n <= 0) return perm;

  const counters = {
    ...(((perm as any).counters || {}) as Record<string, number>),
    '-1/-1': Number((perm as any).counters?.['-1/-1'] || 0) + n,
  };
  const currentDamageSourceIds = Array.isArray((perm as any)?.damageSourceIds)
    ? (perm as any).damageSourceIds
        .map((id: unknown) => String(id || '').trim())
        .filter(Boolean)
    : [];
  const normalizedSourcePermanentId = String(sourcePermanentId || '').trim();
  const damageSourceIds =
    normalizedSourcePermanentId && !currentDamageSourceIds.includes(normalizedSourcePermanentId)
      ? [...currentDamageSourceIds, normalizedSourcePermanentId]
      : currentDamageSourceIds;

  return {
    ...(perm as any),
    counters,
    ...(damageSourceIds.length > 0 ? { damageSourceIds } : {}),
  };
}

function applyDamageToMatchingBattlefield(
  state: GameState,
  amount: number,
  ctx: OracleIRExecutionContext,
  matcher: (permanent: any) => boolean,
  sourceKeywords?: DamageSourceKeywords | null,
  skipPrevention = false,
): {
  state: GameState;
  excessDamageDealtThisWay: number;
  damageDealt: number;
  log: readonly string[];
  lastDamagedBattlefieldPermanentIds: readonly string[];
} {
  let excessDamageThisStep = 0;
  let damageDealt = 0;
  let preventionState = state;
  const log: string[] = [];
  const damagedIds: string[] = [];
  const sourcePermanentId = String(ctx.sourceId || '').trim() || undefined;

  const updatedBattlefield = (state.battlefield || []).map(permanent => {
    if ((permanent as any)?.phasedOut || !matcher(permanent)) return permanent as any;
    const targetPermanentId = String((permanent as any)?.id || '').trim() || undefined;
    let finalAmount = amount;
    if (!skipPrevention) {
      const prevention = previewPreventedDamage(preventionState, amount, sourcePermanentId, { targetPermanentId });
      preventionState = prevention.state ?? preventionState;
      log.push(...prevention.log);
      finalAmount = prevention.remainingDamage;
    }
    if (finalAmount <= 0) {
      return permanent as any;
    }

    if (targetPermanentId) damagedIds.push(targetPermanentId);
    damageDealt += finalAmount;
    excessDamageThisStep += getExcessDamageToPermanent(permanent as any, finalAmount);
    if (hasExecutorClass(permanent as any, 'battle')) return removeDefenseCountersFromBattle(permanent as any, finalAmount);
    if (hasExecutorClass(permanent as any, 'creature')) {
      let damaged = (sourceKeywords?.hasInfect || sourceKeywords?.hasWither)
        ? addMinusCountersToPermanentLikeCreatureFromSource(permanent as any, finalAmount, sourcePermanentId)
        : addDamageToPermanentLikeCreatureFromSource(permanent as any, finalAmount, sourcePermanentId);
      if (sourceKeywords?.hasDeathtouch) {
        damaged = { ...damaged, deathtouchDamageMarked: true };
      }
      return damaged;
    }
    if (hasExecutorClass(permanent as any, 'planeswalker')) return removeLoyaltyFromPlaneswalker(permanent as any, finalAmount, preventionState || state);
    return permanent as any;
  }) as any;

  return {
    state: { ...(preventionState as any), battlefield: updatedBattlefield } as any,
    excessDamageDealtThisWay: Math.max(0, excessDamageThisStep),
    damageDealt,
    log,
    lastDamagedBattlefieldPermanentIds: damagedIds,
  };
}

function stampLastDamagedIds(
  ctx: OracleIRExecutionContext,
  ids: readonly string[] | undefined,
): void {
  const cleaned = [...new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (cleaned.length === 0) return;
  (ctx as any).lastDamagedBattlefieldPermanentIds = cleaned;
}

function resolveMixedDamagePlayers(
  state: GameState,
  mixedPlayers: Iterable<string>,
  ctx: OracleIRExecutionContext
): readonly PlayerID[] {
  const playerIds = new Set<PlayerID>();

  for (const who of mixedPlayers) {
    const ids =
      who === 'you'
        ? resolvePlayers(state, { kind: 'you' } as any, ctx)
        : who === 'each_player'
          ? resolvePlayers(state, { kind: 'each_player' } as any, ctx)
          : who === 'each_opponent'
            ? resolvePlayers(state, { kind: 'each_opponent' } as any, ctx)
            : who === 'each_of_those_opponents'
              ? resolvePlayers(state, { kind: 'each_of_those_opponents' } as any, ctx)
              : who === 'target_player'
                ? resolvePlayers(state, { kind: 'target_player' } as any, ctx)
                : resolvePlayers(state, { kind: 'target_opponent' } as any, ctx);

    for (const id of ids) playerIds.add(id);
  }

  return [...playerIds];
}

export function applyDealDamageStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'deal_damage' }>,
  ctx: OracleIRExecutionContext,
  runtime?: DamageRuntime
): DamageStepHandlerResult {
  return tryApplyPreparedDamageStep(state, step, ctx, (s, st, c) => applyDealDamageStepInner(s, st, c, runtime))
    ?? applyDealDamageStepInner(state, step, ctx, runtime);
}

function applyDealDamageStepInner(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'deal_damage' }>,
  ctx: OracleIRExecutionContext,
  runtime?: DamageRuntime
): DamageStepHandlerResult {
  const misparsedGrant = tryApplyMisparsedDamageGrant(state, step, ctx);
  if (misparsedGrant) return misparsedGrant;
  const trailingCondition = prepareDamageTargetWithTrailingCondition(state, step, ctx);
  if (trailingCondition) return trailingCondition;
  // "any target that isn't a commander" (Lozhan): the restriction is enforced at target selection.
  const restrictedTargetText = (step.target as any)?.kind === 'raw' ? String((step.target as any).text || '') : '';
  if (/\s+that (?:isn't|is not|isn\u2019t) a commander$/i.test(restrictedTargetText)) {
    step = { ...step, target: { ...(step.target as any), text: restrictedTargetText.replace(/\s+that (?:isn't|is not|isn\u2019t) a commander$/i, '') } } as any;
  }
  const compound = tryApplyCompoundOrDividedDamage(state, step, ctx, (s, st, c) => applyDealDamageStep(s, st, c, runtime));
  if (compound) return compound;
  const fight = tryApplyFightDealDamageStep(state, step, ctx);
  if (fight) {
    if (fight.applied === false) return fight;
    stampLastDamagedIds(ctx, fight.lastDamagedBattlefieldPermanentIds);
    return {
      ...fight,
      excessDamageDealtThisWay: Math.max(0, Number(fight.excessDamageDealtThisWay) || 0),
    };
  }

  const fightEarly = trySpecialDealDamageStep(state, step, ctx, 0);
  if (fightEarly) return normalizeSpecialDamageResult(fightEarly);

  const eachDeals = tryApplyEachPermanentDealsToItsSubject(state, step, ctx);
  if (eachDeals) return eachDeals;

  const players = resolvePlayersFromDamageTarget(state, step.target as any, ctx);
  const boundPlayerId = resolveDamageAmountBoundPlayerId(state, step, ctx, players);
  const amount = resolveDamageAmount(
    state,
    step.amount,
    step.source,
    boundPlayerId ? withDamageAmountTargetPlayer(ctx, boundPlayerId) : ctx,
    runtime,
    step.whereX,
  );
  if (amount === null && players.length === 0) {
    const perPlayerCreatures = tryApplyForEachPlayerAndTheirCreaturesDamage({
      state,
      step,
      ctx,
      applyBoundTarget: (next, boundStep, boundCtx) => applyDealDamageStep(next, boundStep, boundCtx, runtime),
    });
    if (perPlayerCreatures) return perPlayerCreatures;
    return {
      applied: false,
      message: `Skipped deal damage (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  const specialDamage = trySpecialDealDamageStep(state, step, ctx, amount ?? 0);
  if (specialDamage) return normalizeSpecialDamageResult(specialDamage);

  let nextState = state;
  const log: string[] = [];
  const pronounSourceId = pronounDamageSourceId(state, step, ctx);
  const damageSourceId = pronounSourceId || String(ctx.sourceId || '').trim() || undefined;
  const damageCtx = pronounSourceId ? { ...ctx, sourceId: pronounSourceId } : ctx;
  const sourceKeywords = resolveDamageSourceKeywords(nextState, damageCtx);

  if (players.length > 0) {
    let totalDamageDealt = 0;
    for (const playerId of players) {
      const playerAmount = resolveDamageAmount(
        nextState,
        step.amount,
        step.source,
        withDamageAmountTargetPlayer(ctx, playerId),
        runtime,
        step.whereX,
      );
      if (playerAmount === null) {
        return {
          applied: false,
          message: `Skipped deal damage (unknown amount): ${step.raw}`,
          reason: 'unknown_amount',
          options: { classification: 'ambiguous' },
        };
      }

      const bridged = resolveBridgedDamageAmount(nextState, playerAmount, ctx, { targetPlayerId: playerId }, damageSourceId);
      nextState = bridged.state;
      log.push(...bridged.log);
      if (bridged.halted) {
        return { applied: true, state: nextState, log, count: 0, excessDamageDealtThisWay: 0 };
      }

      let finalAmount = bridged.amount;
      if (!bridged.usesBridge) {
        const prevention = previewPreventedDamage(nextState, playerAmount, damageSourceId, { targetPlayerId: playerId });
        nextState = prevention.state ?? nextState;
        log.push(...prevention.log);
        finalAmount = prevention.remainingDamage;
      }

      if (finalAmount <= 0) {
        log.push(`All damage to ${playerId} was prevented: ${step.raw}`);
        continue;
      }

      if (sourceKeywords?.hasInfect) {
        const result = adjustPlayerCounter(nextState, playerId, 'poison', finalAmount);
        nextState = result.state;
        log.push(...result.log);
      } else {
        const result = adjustLife(nextState, playerId, -finalAmount);
        nextState = result.state;
        log.push(...result.log);
      }

      if (sourceKeywords?.hasLifelink && sourceKeywords.controllerId) {
        const lifeGain = adjustLife(nextState, sourceKeywords.controllerId, finalAmount);
        nextState = lifeGain.state;
        log.push(...lifeGain.log);
      }

      log.push(`${playerId} is dealt ${finalAmount} damage`);
      totalDamageDealt += finalAmount;
    }

    return { applied: true, state: nextState, log, count: totalDamageDealt, excessDamageDealtThisWay: 0 };
  }

  if (amount === null) {
    return {
      applied: false,
      message: `Skipped deal damage (unknown amount): ${step.raw}`,
      reason: 'unknown_amount',
      options: { classification: 'ambiguous' },
    };
  }

  const singlePermanentId = resolveSinglePermanentDamageTargetId(nextState, step.target, ctx);
  if (singlePermanentId) {
    const targetPermanent = (nextState.battlefield || []).find(
      (permanent: any) => String(permanent?.id || '').trim() === singlePermanentId,
    );
    const bridged = resolveBridgedDamageAmount(nextState, amount, ctx, {
      targetPermanentId: singlePermanentId,
      targetPermanent,
    }, damageSourceId);
    nextState = bridged.state;
    log.push(...bridged.log);
    if (bridged.halted) {
      return { applied: true, state: nextState, log, count: 0, excessDamageDealtThisWay: 0 };
    }

    const result = applyDamageToMatchingBattlefield(
      nextState,
      bridged.amount,
      damageCtx,
      permanent => String((permanent as any)?.id || '').trim() === singlePermanentId,
      sourceKeywords,
      bridged.usesBridge,
    );
    nextState = result.state;
    log.push(...result.log);
    if (sourceKeywords?.hasLifelink && sourceKeywords.controllerId && result.damageDealt > 0) {
      const lifeGain = adjustLife(nextState, sourceKeywords.controllerId, result.damageDealt);
      nextState = lifeGain.state;
      log.push(...lifeGain.log);
    }
    if (result.damageDealt <= 0) {
      log.push(`All damage to ${singlePermanentId} was prevented: ${step.raw}`);
    } else {
      log.push(`Dealt ${result.damageDealt} damage to ${singlePermanentId}`);
    }
    stampLastDamagedIds(ctx, result.lastDamagedBattlefieldPermanentIds);
    return {
      applied: true,
      state: nextState,
      log,
      count: result.damageDealt,
      excessDamageDealtThisWay: result.excessDamageDealtThisWay,
      lastDamagedBattlefieldPermanentIds: result.lastDamagedBattlefieldPermanentIds,
    };
  }

  if ((step.target as any)?.kind === 'raw') {
    const rawText = String(((step.target as any).text || '') as any).trim();
    const singleCreatureId = resolveSingleCreatureTargetId(nextState, step.target as any, ctx);
    if (singleCreatureId) {
      const targetPermanent = (nextState.battlefield || []).find(
        (permanent: any) => String(permanent?.id || '').trim() === singleCreatureId,
      );
      const bridged = resolveBridgedDamageAmount(nextState, amount, ctx, {
        targetPermanentId: singleCreatureId,
        targetPermanent,
      }, damageSourceId);
      nextState = bridged.state;
      log.push(...bridged.log);
      if (bridged.halted) {
        return { applied: true, state: nextState, log, count: 0, excessDamageDealtThisWay: 0 };
      }

      const result = applyDamageToMatchingBattlefield(
        nextState,
      bridged.amount,
      damageCtx,
      permanent => String((permanent as any)?.id || '').trim() === singleCreatureId,
        sourceKeywords,
        bridged.usesBridge,
      );
      nextState = result.state;
      log.push(...result.log);
      if (sourceKeywords?.hasLifelink && sourceKeywords.controllerId && result.damageDealt > 0) {
        const lifeGain = adjustLife(nextState, sourceKeywords.controllerId, result.damageDealt);
        nextState = lifeGain.state;
        log.push(...lifeGain.log);
      }
      if (result.damageDealt <= 0) {
        log.push(`All damage to ${rawText} was prevented: ${step.raw}`);
      } else {
        log.push(`Dealt ${result.damageDealt} damage to ${rawText}`);
      }
      stampLastDamagedIds(ctx, result.lastDamagedBattlefieldPermanentIds);
      return {
        applied: true,
        state: nextState,
        log,
        count: result.damageDealt,
        excessDamageDealtThisWay: result.excessDamageDealtThisWay,
        lastDamagedBattlefieldPermanentIds: result.lastDamagedBattlefieldPermanentIds,
      };
    }

    const mixed = isSingleTargetDamagePhrase(rawText) ? null : parseDeterministicMixedDamageTarget(rawText);
    if (mixed) {
      let totalDamageDealt = 0;
      for (const playerId of resolveMixedDamagePlayers(nextState, mixed.players, ctx)) {
        const prevention = previewPreventedDamage(nextState, amount, damageSourceId, { targetPlayerId: playerId });
        nextState = prevention.state ?? nextState;
        log.push(...prevention.log);
        const finalAmount = prevention.remainingDamage;
        if (finalAmount <= 0) {
          log.push(`All damage to ${playerId} was prevented: ${step.raw}`);
          continue;
        }

        const result = adjustLife(nextState, playerId, -finalAmount);
        nextState = result.state;
        log.push(...result.log);
        log.push(`${playerId} is dealt ${finalAmount} damage`);
        totalDamageDealt += finalAmount;
      }

      let excessDamageDealtThisWay = 0;
      const mixedDamagedIds: string[] = [];
      for (const selector of mixed.selectors) {
        const result = applyDamageToMatchingBattlefield(
          nextState,
          amount,
          damageCtx,
          permanent => permanentMatchesSelector(permanent as any, selector, ctx),
          sourceKeywords
        );
        nextState = result.state;
        log.push(...result.log);
        excessDamageDealtThisWay += result.excessDamageDealtThisWay;
        totalDamageDealt += result.damageDealt;
        mixedDamagedIds.push(...result.lastDamagedBattlefieldPermanentIds);
      }

      if (sourceKeywords?.hasLifelink && sourceKeywords.controllerId && totalDamageDealt > 0) {
        const lifeGain = adjustLife(nextState, sourceKeywords.controllerId, totalDamageDealt);
        nextState = lifeGain.state;
        log.push(...lifeGain.log);
      }

      log.push(`Dealt ${totalDamageDealt} damage to ${rawText}`);
      stampLastDamagedIds(ctx, mixedDamagedIds);
      return {
        applied: true,
        state: nextState,
        log,
        count: totalDamageDealt,
        excessDamageDealtThisWay: Math.max(0, excessDamageDealtThisWay),
        lastDamagedBattlefieldPermanentIds: mixedDamagedIds,
      };
    }
  }

  if ((step.target as any)?.kind === 'raw') {
    const rawText = String(((step.target as any).text || '') as any).trim();
    const normalized = normalizeRepeatedEachAllInList(rawText);
    const selector = isSingleTargetDamagePhrase(rawText) ? null : parseDamageBattlefieldSelector(normalized);

    if (selector) {
      const disallowed = selector.types.some(
        type => type === 'land' || type === 'artifact' || type === 'enchantment' || type === 'permanent' || type === 'nonland_permanent'
      );
      if (disallowed) {
        return {
          applied: false,
          message: `Skipped deal damage (unsupported permanent types): ${step.raw}`,
          reason: 'unsupported_permanent_types',
        };
      }

      const result = applyDamageToMatchingBattlefield(
        nextState,
        amount,
        damageCtx,
        permanent => permanentMatchesSelector(permanent as any, selector, ctx)
          && !permanentIsExcludedAntecedentCreature(permanent, selector, ctx as any),
        sourceKeywords
      );
      nextState = result.state;
      log.push(...result.log);
      if (sourceKeywords?.hasLifelink && sourceKeywords.controllerId && result.damageDealt > 0) {
        const lifeGain = adjustLife(nextState, sourceKeywords.controllerId, result.damageDealt);
        nextState = lifeGain.state;
        log.push(...lifeGain.log);
      }
      if (result.damageDealt <= 0) {
        log.push(`All damage to ${normalized} was prevented: ${step.raw}`);
      } else {
        log.push(`Dealt ${result.damageDealt} damage to ${normalized}`);
      }
      stampLastDamagedIds(ctx, result.lastDamagedBattlefieldPermanentIds);
      return {
        applied: true,
        state: nextState,
        log,
        count: result.damageDealt,
        excessDamageDealtThisWay: result.excessDamageDealtThisWay,
        lastDamagedBattlefieldPermanentIds: result.lastDamagedBattlefieldPermanentIds,
      };
    }
  }

  return resolveDamageTargetFallback({
    state: nextState,
    step,
    ctx,
    amount,
    applyBoundTarget: (boundState, boundStep, boundCtx) => applyDealDamageStep(boundState, boundStep, boundCtx, runtime),
  });
}

export function applyPreventDamageStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'prevent_damage' }>,
  ctx: OracleIRExecutionContext,
): PreventDamageStepHandlerResult {
  return tryApplyPreventDamageExtensions(state, step, ctx, applyBasePreventDamageStep) ?? applyBasePreventDamageStep(state, step, ctx);
}

export function applyDamageCantBePreventedStep(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'damage_cant_be_prevented' }>,
  _ctx: OracleIRExecutionContext
): PreventDamageStepHandlerResult {
  return {
    applied: true,
    state: registerDamageCantBePreventedThisTurn(state),
    log: ['Damage cannot be prevented this turn'],
  };
}
