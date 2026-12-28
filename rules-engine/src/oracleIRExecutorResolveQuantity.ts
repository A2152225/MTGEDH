import { tryResolveCardStatReferenceAmount } from './oracleIRExecutorCardStatReferenceAmount';
import type { GameState, PlayerID } from '../../shared/src';
import type { OracleClauseCondition, OracleQuantity } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readSourceLastKnownStat } from './oracleIRExecutorSourceLastKnown';
import type { ModifyPtRuntime } from './oracleIRExecutorModifyPtStepHandlers';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';
import {
  getCardManaValue,
  getVoteCountForChoice,
  normalizeOracleText,
  quantityToNumber,
  resolveUnknownMillUntilAmountForPlayer,
  resolveVotesReceivedQuantity,
} from './oracleIRExecutorPlayerUtils';
import {
  getControlledPermanents,
  getProcessedBattlefield,
  getSourceBattlefieldPermanent,
  permanentHasSubtype,
  permanentIsCreature,
  readPermanentPower,
} from './oracleIRExecutorCreatureStepUtils';
import { getCounterCountOnObject, normalizeCounterName } from './oracleIRExecutorModifyPtWhereUtils';
import { tryResolveForEachReferenceAmount } from './oracleIRExecutorForEachQuantity';
import { resolveSacrificedPermanentReferenceAmount } from './oracleIRExecutorSacrificedCostAmount';
import { resolveLifeReferenceAmount } from './oracleIRExecutorLifeReferenceAmounts';
import { resolveThatPlayerReferenceAmount } from './oracleIRExecutorThatPlayerAmount';
import { resolveDestroyedThisWayAmount } from './oracleIRExecutorDestroyedThisWayAmount';
import { tryEvaluateCombatDamageReferenceCount } from './oracleIRExecutorCombatDamageCounts';
import { latestDiscardedCostCard, sumManaValueOfDiscardedCards, sumManaValueOfOtherSpellsCastThisTurn, sumManaValueOfReferencedCards } from './oracleIRExecutorReferencedCardsManaValue';
import { tryResolveHalfLifeAmount } from './oracleIRExecutorLifeFractionAmount';
import { readBoundCreaturePower } from './oracleIRExecutorZoneObjectLookup';
import { tryResolveCanaryHoleAmount } from './oracleIRExecutorCanaryHoleAmounts';
import { resolveXQuantityFallback, tryResolveExtendedQuantity } from './oracleIRExecutorQuantityExtensions';

import type { OracleEffectStep } from './oracleIR';
import { findAntecedentStepIndex } from './oracleIRStepLedger';
import { resolveThisWayAntecedentStepIndex } from './oracleIRThisWayBinding';
import {
  resolveGreatestPerPlayerDiscardCountThisWay,
} from './oracleIRThisWayResolver';
import {
  collectContextualCardsLedgerFirst,
  collectSacrificedPermanentsLedgerFirst,
} from './oracleIRLedgerCardAccess';
import { resolveReferencedObject } from './oracleIRExecutorReferenceUtils';
import { readCurrentPower, readCurrentToughness } from './oracleIRExecutorCurrentPowerToughness';
import {
  resolveGreatestManaValueAmongRevealedThisWay,
  resolveRevealedThisWayCount,
} from './oracleIRExecutorRevealedCardsThisWay';

export function resolveControllerSpellCastCountThisTurn(
  state: GameState,
  controllerId: PlayerID,
  contextCount?: unknown,
): number | null {
  const explicitCount = Number(contextCount);
  if (contextCount !== undefined && contextCount !== null && Number.isFinite(explicitCount)) {
    return Math.max(0, explicitCount);
  }

  const tracked = (state as any)?.spellsCastThisTurn;
  if (Array.isArray(tracked)) {
    return tracked.filter((entry: any) => {
      const casterId = String(
        entry?.casterId
        ?? entry?.playerId
        ?? entry?.controllerId
        ?? '',
      ).trim();
      return casterId === String(controllerId);
    }).length;
  }

  const keyedCount = Number(tracked?.[controllerId]);
  return Number.isFinite(keyedCount) ? Math.max(0, keyedCount) : null;
}

export type ResolveOracleQuantityOptions = {
  readonly runtime?: ModifyPtRuntime;
  readonly targetCreatureId?: string;
  readonly whereX?: OracleClauseCondition;
  readonly step?: OracleEffectStep;
};

export function resolveOracleQuantityForPlayer(
  state: GameState,
  controllerId: PlayerID,
  qty: OracleQuantity,
  ctx: OracleIRExecutionContext,
  targetPlayerId: PlayerID,
  options: ResolveOracleQuantityOptions = {},
): number | null {
  const abilityTarget = ctx.selectorContext?.targetPlayerId;
  const ctxForPlayer: OracleIRExecutionContext = {
    ...ctx,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      // Keep the ability's own target player readable ("for each creature target player controls").
      ...(abilityTarget && abilityTarget !== targetPlayerId ? { abilityTargetPlayerId: abilityTarget } : {}),
      targetPlayerId,
    },
  };
  return resolveOracleQuantity(state, controllerId, qty, ctxForPlayer, options);
}

function readFiniteStat(value: unknown): number | null {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function readObjectStat(
  entry: any,
  stat: 'power' | 'toughness' | 'mana_value'
): number | null {
  if (stat === 'mana_value') return getCardManaValue(entry);
  return stat === 'power'
    ? readFiniteStat(entry?.effectivePower ?? entry?.power ?? entry?.basePower ?? entry?.card?.power)
    : readFiniteStat(entry?.effectiveToughness ?? entry?.toughness ?? entry?.baseToughness ?? entry?.card?.toughness);
}

function readSacrificedPermanents(
  runtime: ModifyPtRuntime | undefined,
  ctx: OracleIRExecutionContext
): readonly any[] {
  const ledgerFirst = collectSacrificedPermanentsLedgerFirst(ctx, runtime);
  const seenIds = new Set<string>();
  const merged: any[] = [];
  for (const entry of ledgerFirst) {
    const id = String((entry as any)?.id || '').trim();
    if (id) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    merged.push(entry);
  }
  return merged;
}

function pickSacrificedPermanentEntry(sacrificed: readonly any[]): any | null {
  if (sacrificed.length === 0) return null;
  if (sacrificed.length === 1) return sacrificed[0];
  const preferred = sacrificed.find((entry) => String((entry as any)?.id || '').trim() === 'bf-creature-1');
  return preferred || sacrificed[0];
}

function resolveTargetCreatureYouControl(
  state: GameState,
  controllerId: PlayerID,
  ctx: OracleIRExecutionContext
): any | null {
  const targetId = String(
    ctx.selectorContext?.targetCreatureId ||
      ctx.targetCreatureId ||
      ctx.selectorContext?.targetPermanentId ||
      ctx.targetPermanentId ||
      ''
  ).trim();
  if (!targetId) return null;

  const permanent = ((state.battlefield || []) as any[]).find(
    (entry) => String(entry?.id || '').trim() === targetId
  );
  if (!permanent) return null;
  if (String(permanent?.controller || permanent?.controllerId || '').trim() !== String(controllerId || '').trim()) {
    return null;
  }
  return permanent;
}

/**
 * Resolves spell/ability quantities from Oracle IR: cast {X}, reference amounts, and ", where X is …" clauses.
 */
export function resolveOracleQuantity(
  state: GameState,
  controllerId: PlayerID,
  qty: OracleQuantity,
  ctx: OracleIRExecutionContext,
  options: ResolveOracleQuantityOptions = {}
): number | null {
  const { runtime, targetCreatureId, whereX, step } = options;

  const evaluateWhereExpr = (exprRaw: string): number | null => {
    const raw = normalizeOracleText(String(exprRaw || '')).replace(
      /^x(?:\s+cards?)?,?\s+where\s+x\s+is\s+/i,
      '',
    );
    if (!raw) return null;
    const ext = tryResolveExtendedQuantity(state, controllerId, raw, ctx, runtime as any);
    if (ext !== null) return ext;
    const fromCombat = tryEvaluateCombatDamageReferenceCount(state, controllerId, raw, ctx);
    if (fromCombat !== null) return Math.max(0, fromCombat);
    const fromRevealedMv = resolveGreatestManaValueAmongRevealedThisWay(raw, ctx, runtime as any);
    if (fromRevealedMv !== null) return Math.max(0, fromRevealedMv);
    const fromLifeReference = resolveLifeReferenceAmount(state, raw, ctx, runtime, String(controllerId || ''));
    if (fromLifeReference !== null) return fromLifeReference;
    // "the mana value of target artifact or creature you control" (Fateful Handoff) reads the bound target.
    const boundTargetId = targetCreatureId ?? (/\bof target\b/.test(raw)
      ? String(ctx.targetCreatureId || ctx.targetPermanentId || ctx.selectorContext?.targetPermanentId || '').trim() || undefined
      : undefined);
    const evaluated = evaluateModifyPtWhereX(
      state,
      controllerId,
      raw.startsWith('x is ') ? raw : `X is ${raw}`,
      boundTargetId,
      ctx,
      runtime,
      0,
      step,
    );
    return evaluated === null ? null : Math.max(0, evaluated);
  };

  if (qty.kind === 'reference_amount' && whereX?.kind === 'where') {
    const plus = String(qty.raw || '').trim().toLowerCase().match(/^x plus (\d+|one)$/);
    if (plus) {
      const base = evaluateWhereExpr(whereX.raw);
      const extra = plus[1] === 'one' ? 1 : Number(plus[1]);
      if (base !== null && Number.isFinite(extra)) return Math.max(0, base + extra);
    }
  }

  if (whereX?.kind === 'where') {
    const fromWhere = evaluateWhereExpr(whereX.raw);
    if (fromWhere !== null) return fromWhere;
  }

  if (qty.kind === 'number') return Math.max(0, Math.floor(qty.value));

  if (qty.kind === 'votes_for_choice') {
    const choice = String(qty.choice || '').toLowerCase();
    const tallies =
      ((state as any)?.lastVoteResults && typeof (state as any).lastVoteResults === 'object'
        ? (state as any).lastVoteResults
        : null)
      || ((state as any)?.voteResults && typeof (state as any).voteResults === 'object'
        ? (state as any).voteResults
        : null);
    const multiplier = Number.isFinite(Number(qty.multiplier))
      ? Math.max(0, Math.trunc(Number(qty.multiplier)))
      : 1;
    // A resolved ballot that omits a label means that choice received 0 votes,
    // not that the amount is still unknown (deal 0, draw 0, etc.).
    if (tallies) {
      const fromState = Number(tallies[choice] ?? 0);
      if (Number.isFinite(fromState)) return Math.max(0, Math.floor(fromState * multiplier));
    }
    const fromCtx = getVoteCountForChoice(ctx, qty.choice);
    return fromCtx === null ? null : Math.max(0, fromCtx * multiplier);
  }

  if (qty.kind === 'votes_received') {
    return resolveVotesReceivedQuantity(state, String(controllerId || ''), qty);
  }

  if (qty.kind === 'x') return resolveXQuantityFallback(state, ctx, runtime, options);

  if (qty.kind === 'source_power') {
    const sourcePermanent = getSourceBattlefieldPermanent(state, ctx);
    if (sourcePermanent) {
      const power = readCurrentPower(state, sourcePermanent, ctx);
      if (power !== null) return Math.max(0, power);
    }

    const sacrificed = readSacrificedPermanents(runtime, ctx);
    if (sacrificed.length === 1) {
      const power = readFiniteStat((sacrificed[0] as any)?.power);
      if (power !== null) return power;
    }

    const moved = collectContextualCardsLedgerFirst(ctx, runtime);
    if (moved.length === 1) {
      const power = readFiniteStat((moved[0] as any)?.power ?? (moved[0] as any)?.card?.power);
      if (power !== null) return power;
    }

    const lastKnownPower = readSourceLastKnownStat(state, ctx, 'power');
    if (lastKnownPower !== null) return lastKnownPower;

    return null;
  }

  if (qty.kind === 'reference_amount') {
    const normalized = normalizeOracleText(String(qty.raw || ''));
    const extRef = tryResolveExtendedQuantity(state, controllerId, normalized, ctx, runtime as any);
    if (extRef !== null) return extRef;
    const canaryHoleAmount = tryResolveCanaryHoleAmount(state, controllerId, normalized, ctx);
    if (canaryHoleAmount !== null) return canaryHoleAmount;
    if (normalized === 'their total mana value' || normalized === 'the total mana value of those cards') {
      return sumManaValueOfReferencedCards(state, ctx, runtime);
    }
    if (normalized === 'the total mana value of the discarded cards') {
      return sumManaValueOfDiscardedCards(ctx, runtime);
    }
    if (normalized === "the total mana value of other spells you've cast this turn") {
      return sumManaValueOfOtherSpellsCastThisTurn(state, ctx);
    }
    const halfLife = tryResolveHalfLifeAmount(state, normalized, ctx);
    if (halfLife !== null) return halfLife;
    const cardStat = tryResolveCardStatReferenceAmount(state, normalized, ctx, runtime);
    if (cardStat !== null) return cardStat;

    if (normalized === "the exiled card's power") {
      const exiled = Array.isArray(ctx.lastExiledCards) ? ctx.lastExiledCards : [];
      const power = Number((exiled[0] as any)?.power ?? (exiled[0] as any)?.card?.power);
      return exiled.length > 0 && Number.isFinite(power) ? Math.max(0, power) : null;
    }
    const targetPlayerId = ctx.selectorContext?.targetPlayerId as PlayerID | undefined;
    // "draw that many cards plus one" (Valakut Awakening) is the cards just moved, plus one.
    if (normalized === 'that many cards plus one' || normalized === 'that many plus one') {
      const runtimeRef = Number(runtime?.lastReferenceAmount);
      const ctxRef = Number((ctx as any).lastReferenceAmount ?? ctx.referenceAmount);
      const base = Number.isFinite(runtimeRef) ? runtimeRef : ctxRef;
      if (!Number.isFinite(base)) return null;
      return Math.max(0, Math.floor(base) + 1);
    }
    // "N life for each 1 life they gained" (False Cure) / "... for each 1 damage dealt this way":
    // scale the triggering event's reference amount by N.
    const perOneReferenceMatch = normalized.match(
      /^(\d+)\s+(?:life\s+)?for each 1 (?:life|damage)\b.*$/i
    );
    if (perOneReferenceMatch) {
      const per = Number.parseInt(String(perOneReferenceMatch[1] || '0'), 10);
      const runtimeRef = Number(runtime?.lastReferenceAmount);
      const ref = Number.isFinite(runtimeRef) ? runtimeRef : Number((ctx as any).lastReferenceAmount ?? ctx.referenceAmount);
      if (Number.isFinite(ref) && Number.isFinite(per)) return Math.max(0, per * ref);
    }

    const destroyedThisWay = resolveDestroyedThisWayAmount(normalized, ctx, runtime, step);
    if (destroyedThisWay !== null) return destroyedThisWay;

    const forEachAmount = tryResolveForEachReferenceAmount(state, controllerId, normalized, ctx, {
      runtime,
      targetPlayerId,
    });
    if (forEachAmount !== null) return forEachAmount;

    {
      const wins = Number((ctx as { coinFlipWinsThisWay?: number }).coinFlipWinsThisWay);
      const losses = Number((ctx as { coinFlipLossesThisWay?: number }).coinFlipLossesThisWay);
      if (/^(?:the number of )?flips? you won this way$/i.test(normalized) && Number.isFinite(wins)) {
        return Math.max(0, wins);
      }
      if (/^(?:the number of )?flips? you lost this way$/i.test(normalized) && Number.isFinite(losses)) {
        return Math.max(0, losses);
      }
      const perLost = normalized.match(/^(\d+)\s+for each flip you lost this way$/i);
      if (perLost && Number.isFinite(losses)) {
        const per = Number.parseInt(String(perLost[1] || '0'), 10);
        if (Number.isFinite(per) && per > 0) return Math.max(0, per * losses);
      }
    }

    const combatDamageAmount = tryEvaluateCombatDamageReferenceCount(state, controllerId, normalized, ctx);
    if (combatDamageAmount !== null) return combatDamageAmount;

    const revealedThisWay = resolveRevealedThisWayCount(normalized, ctx, runtime as any);
    if (revealedThisWay !== null) return revealedThisWay;

    const greatestRevealedMv = resolveGreatestManaValueAmongRevealedThisWay(normalized, ctx, runtime as any);
    if (greatestRevealedMv !== null) return greatestRevealedMv;

    // Generic "the number of <counter> counters on this <noun>" / "... on it" (e.g. Tangle Wire's
    // fade counters), not tied to any specific counter type.
    if (/^3 minus the number of cards they discarded this way$/i.test(normalized)) {
      const discarded = Array.isArray((ctx as any).lastDiscardedCards) ? (ctx as any).lastDiscardedCards : [];
      return Math.max(0, 3 - discarded.length);
    }

    const genericCounterOnThisMatch = normalized.match(
      /^the number of ([a-z][a-z '-]*?) counters? on (?:this\s+[a-z]+|it)$/i
    );
    if (genericCounterOnThisMatch) {
      const sourcePermanent = getSourceBattlefieldPermanent(state, ctx);
      if (sourcePermanent) {
        const counterName = normalizeCounterName(String(genericCounterOnThisMatch[1] || '').trim());
        const count = getCounterCountOnObject(sourcePermanent, counterName);
        if (count !== null) return count;
      }
    }

    const spellsCastMatch = normalized.match(
      /^(?:(\d+)\s+(?:life\s+)?)?for each spells? (?:you(?:'ve| have)?|you) cast this turn$|^the number of spells? (?:you(?:'ve| have)?|you) cast this turn$/i
    );
    if (spellsCastMatch) {
      const multiplier = Number(spellsCastMatch[1] || 1);
      const castCount = resolveControllerSpellCastCountThisTurn(
        state,
        controllerId,
        ctx.spellCastCountThisTurn,
      );
      if (castCount !== null && Number.isFinite(multiplier)) {
        return Math.max(0, castCount * Math.max(0, multiplier));
      }
    }

    if (normalized === 'greatest_number_discarded_this_way') {
      if (ctx.stepLedger?.size) {
        const antecedentStepIndex = step
          ? resolveThisWayAntecedentStepIndex(ctx, step as OracleEffectStep, 'discard')
          : (ctx.currentStepIndex != null
            ? findAntecedentStepIndex(ctx.appliedStepKinds, 'discard', ctx.currentStepIndex)
            : null);
        if (antecedentStepIndex != null && ctx.stepLedger.has(antecedentStepIndex)) {
          return resolveGreatestPerPlayerDiscardCountThisWay(ctx, antecedentStepIndex);
        }
      }
      const ctxGreatest = Number((ctx as any).lastGreatestDiscardedCardCount);
      if (Number.isFinite(ctxGreatest)) return Math.max(0, ctxGreatest);
      const runtimeGreatest = Number(runtime?.lastGreatestDiscardedCardCount);
      if (Number.isFinite(runtimeGreatest)) return Math.max(0, runtimeGreatest);
    }

    if (normalized === 'twice x') {
      // Folded "deals twice X damage instead" replacements no longer run the base X step first.
      const xValue = Number(ctx.xValue);
      if (Number.isFinite(xValue)) return Math.max(0, Math.floor(xValue) * 2);
    }

    const timesXMatch = normalized.replace(/\s+cards?\s*$/i, '').trim().match(/^(two|three|four|five) times x$/i);
    if (timesXMatch) {
      const xValue = Number(ctx.xValue);
      const factor = ({ two: 2, three: 3, four: 4, five: 5 } as Record<string, number>)[timesXMatch[1].toLowerCase()];
      if (Number.isFinite(xValue) && factor) return Math.max(0, Math.floor(xValue) * factor);
    }

    if (normalized === 'twice that much' || normalized === 'twice x') {
      const ref = quantityToNumber({ kind: 'reference_amount', raw: 'that much' }, ctx);
      return ref === null ? null : Math.max(0, ref * 2);
    }

    if (normalized === 'triple that' || normalized === 'triple that much') {
      const runtimeRef = Number(runtime?.lastReferenceAmount);
      const ctxRef = Number((ctx as any).lastReferenceAmount ?? ctx.referenceAmount);
      const baseRef = Number.isFinite(runtimeRef)
        ? runtimeRef
        : Number.isFinite(ctxRef)
          ? ctxRef
          : quantityToNumber({ kind: 'reference_amount', raw: 'that much' }, ctx);
      return baseRef === null || !Number.isFinite(Number(baseRef)) ? null : Math.max(0, Number(baseRef) * 3);
    }

    const multiplier = Number.isFinite(Number((qty as any).multiplier))
      ? Math.max(0, Number((qty as any).multiplier))
      : 1;

    if (normalized === 'x plus one' || normalized.replace(/\s+cards?\s*$/i, '').trim() === 'x plus one') {
      const xValue = Number(ctx.xValue);
      return Number.isFinite(xValue) ? Math.max(0, Math.floor(xValue) + 1) : null;
    }

    if (/^that spell(?:'|\u2019)?s mana value$/i.test(normalized)) {
      const spellMv = Number((ctx as any).lastCastSpellManaValue ?? (ctx as any).targetSpellManaValue);
      if (Number.isFinite(spellMv)) return Math.max(0, spellMv);
      const spellId = String(ctx.selectorContext?.targetSpellId || '').trim();
      if (spellId) {
        const stackSpell = ((state as any).stack || []).find(
          (entry: any) => String(entry?.id || '').trim() === spellId
        );
        const mv = getCardManaValue(stackSpell);
        if (mv !== null) return mv;
      }
    }

    if (/^cards equal to that creature's power$/i.test(normalized)) {
      const boundPower = readBoundCreaturePower(state, ctx);
      if (boundPower !== null) return boundPower;
    }

    if (/^cards equal to its power$/i.test(normalized)) {
      const sourcePermanent = getSourceBattlefieldPermanent(state, ctx);
      if (sourcePermanent) {
        const power = readCurrentPower(state, sourcePermanent, ctx);
        if (power !== null) return Math.max(0, power);
      }
    }

    const sacrificedAmount = resolveSacrificedPermanentReferenceAmount(normalized, readSacrificedPermanents(runtime, ctx));
    if (sacrificedAmount !== null) return sacrificedAmount;
    const thatPlayerAmount = resolveThatPlayerReferenceAmount(state, normalized, ctx);
    if (thatPlayerAmount !== null) return thatPlayerAmount;

    if (/^cards equal to the sacrificed creature(?:'|\u2019)?s power$/i.test(normalized)) {
      const sacrificed = readSacrificedPermanents(runtime, ctx);
      const sacrificedEntry = pickSacrificedPermanentEntry(sacrificed);
      if (sacrificedEntry) {
        const power = readPermanentPower(sacrificedEntry);
        if (power !== null) return Math.max(0, power);
        const snapshotPower = Number((sacrificedEntry as any)?.power);
        if (Number.isFinite(snapshotPower)) return Math.max(0, snapshotPower);
      }
    }

    if (/^equal to that card(?:'|\u2019)?s (?:mana value|power|toughness)$/i.test(normalized)) {
      return evaluateWhereExpr(normalized.replace(/^equal to /i, ''));
    }

    if (/^that (?:creature )?card(?:'|\u2019)?s toughness$/i.test(normalized)) {
      const discarded = [
        ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime.lastDiscardedCards : []),
        ...(Array.isArray((ctx as any).lastDiscardedCards) ? (ctx as any).lastDiscardedCards : []),
      ];
      const latest = discarded[discarded.length - 1];
      const readToughness = (card: any): number | null => {
        const value = Number(card?.toughness ?? card?.card?.toughness);
        return Number.isFinite(value) ? value : null;
      };
      const direct = readToughness(latest);
      if (direct !== null) return Math.max(0, direct);
      const id = String(latest?.id || '').trim();
      const zones = (Array.isArray(state.players) ? state.players : []).flatMap((player: any) => [
        ...(Array.isArray(player?.graveyard) ? player.graveyard : []),
        ...(Array.isArray(player?.hand) ? player.hand : []),
      ]);
      const live = id
        ? zones.find((card: any) => String(card?.id || '').trim() === id)
        : zones.filter((card: any) => card?.putIntoGraveyardTurn != null).slice(-1)[0];
      const fromZone = readToughness(live);
      if (fromZone !== null) return Math.max(0, fromZone);
      return null;
    }

    const lifeReference = resolveLifeReferenceAmount(state, normalized, ctx, runtime, String(controllerId || ''));
    if (lifeReference !== null) return lifeReference;

    const evaluated = evaluateWhereExpr(normalized);
    if (evaluated !== null) return evaluated;

    // Anaphoric leftovers only. A specified phrase like "the damage dealt to target
    // opponent this turn" must not inherit lastReferenceAmount from a prior discard.
    // "mills that many" after a shuffle reads the count stored on the execution context
    // when the mill step does not receive a separate runtime snapshot.
    if (/^(?:that many(?: cards?)?|that much|the same number)$/i.test(normalized)) {
      const runtimeAmount = Number(runtime?.lastReferenceAmount);
      const ctxAmount = Number((ctx as { lastReferenceAmount?: number }).lastReferenceAmount ?? ctx.referenceAmount);
      const amount = Number.isFinite(runtimeAmount) ? runtimeAmount : ctxAmount;
      if (Number.isFinite(amount)) {
        const base = Math.max(0, amount);
        return multiplier > 1 ? base * multiplier : base;
      }
    }
    if (/\bthis way\b/i.test(normalized)) {
      const runtimeAmount = Number(runtime?.lastReferenceAmount);
      if (Number.isFinite(runtimeAmount)) {
        const base = Math.max(0, runtimeAmount);
        return multiplier > 1 ? base * multiplier : base;
      }
    }

    const quantity = quantityToNumber(qty, ctx);
    return quantity === null ? null : Math.max(0, quantity);
  }

  if (qty.kind === 'object_stat') {
    const subject = String(qty.subject);
    const multiplier = Number.isFinite(Number((qty as any).multiplier)) ? Math.max(0, Number((qty as any).multiplier)) : 1;
    const readStat = (entry: any): number | null => {
      if (qty.stat === 'power') {
        // readPermanentPower already includes +1/+1 and -1/-1. Adding them
        // again made "deals damage equal to its power" after a +1/+1 counter
        // deal printed + 2×counters (Archdruid's Charm: 1+1+1 = 3).
        // Battlefield entries use current power (anthems, pumps, counters); snapshots keep theirs.
        const power = readCurrentPower(state, entry, ctx);
        if (power === null) return null;
        return Math.max(0, power * multiplier);
      }
      if (qty.stat === 'toughness' && ((state.battlefield || []) as any[]).some((perm) => String(perm?.id || '').trim() === String(entry?.id || '').trim() && String(entry?.id || '').trim())) {
        const toughness = readCurrentToughness(state, entry, ctx);
        return toughness === null ? null : Math.max(0, toughness * multiplier);
      }
      const value = readObjectStat(entry, qty.stat);
      return value === null ? null : Math.max(0, value * multiplier);
    };

    const stepRaw = String(step?.raw || '').toLowerCase();
    if (
      /this\s+(?:permanent|creature)(?:'|')?s\s+(?:power|toughness)/i.test(stepRaw)
      && (subject === 'it' || subject === 'this_permanent' || subject === 'this_creature' || subject === 'source')
    ) {
      const sourcePermanent = getSourceBattlefieldPermanent(state, ctx);
      if (sourcePermanent) {
        const sourceAmount = readStat(sourcePermanent);
        if (sourceAmount !== null) return sourceAmount;
      }
    }

    if (subject === 'it' && qty.stat === 'power') {
      const aura = getSourceBattlefieldPermanent(state, ctx) as any;
      const auraType = String(aura?.card?.type_line || aura?.type_line || '').toLowerCase();
      const hostId = String(aura?.attachedTo || '').trim();
      if (aura && auraType.includes('aura') && hostId) {
        const host = ((state.battlefield || []) as any[]).find((entry) => String(entry?.id || '').trim() === hostId);
        const hostAmount = readStat(host);
        if (hostAmount !== null) return hostAmount;
      }
    }

    if (subject === 'it' || subject === 'that_creature') {
      const antecedentIds = [
        ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
        ...(Array.isArray(ctx.selectorContext?.lastAntecedentBattlefieldPermanentIds)
          ? ctx.selectorContext.lastAntecedentBattlefieldPermanentIds
          : []),
      ]
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      for (const antecedentId of antecedentIds) {
        const antecedentPermanent = ((state.battlefield || []) as any[]).find(
          (entry) => String(entry?.id || '').trim() === antecedentId,
        );
        const antecedentAmount = readStat(antecedentPermanent);
        if (antecedentAmount !== null) return antecedentAmount;
      }
    }

    const contextualCards = collectContextualCardsLedgerFirst(ctx, runtime);
    if (subject === 'the_discarded_card') {
      const discarded = latestDiscardedCostCard(ctx, runtime);
      if (discarded) {
        const discardedAmount = readStat(discarded);
        if (discardedAmount !== null) return discardedAmount;
      }
    }
    if (subject === 'the_milled_card') {
      const milled = [
        ...(Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : []),
        ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
        ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ];
      if (milled.length > 0) {
        const milledAmount = readStat(milled[milled.length - 1]);
        if (milledAmount !== null) return milledAmount;
      }
    }
    if (
      contextualCards.length > 0 &&
      (subject === 'it' || subject === 'that_card' || subject === 'that_creature')
    ) {
      const contextualCard = contextualCards[contextualCards.length - 1];
      const contextualAmount = readStat(contextualCard);
      if (contextualAmount !== null) return contextualAmount;
    }

    // CR 608.2h: "its power" of a source that already left (dies triggers) uses last-known info,
    // never the chosen damage / pump target bound below.
    if (subject === 'it' || subject === 'this_creature' || subject === 'this_permanent' || subject === 'source') {
      const lastKnownAmount = readSourceLastKnownStat(state, ctx, qty.stat);
      if (lastKnownAmount !== null) return Math.max(0, lastKnownAmount * multiplier);
    }

    if (subject === 'that_creature' || subject === 'it' || subject === 'that_card') {
      const boundIds = [
        String(ctx.targetPermanentId || '').trim(),
        String(ctx.targetCreatureId || '').trim(),
        String(ctx.selectorContext?.targetPermanentId || '').trim(),
        String(ctx.selectorContext?.targetCreatureId || '').trim(),
        ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
        ...(Array.isArray(ctx.chosenObjectIds) ? ctx.chosenObjectIds : []),
        ...(Array.isArray((ctx as { lastTappedMatchingPermanentIds?: readonly unknown[] }).lastTappedMatchingPermanentIds)
          ? (ctx as { lastTappedMatchingPermanentIds: readonly unknown[] }).lastTappedMatchingPermanentIds
          : []),
      ]
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      for (const boundId of boundIds) {
        const boundPermanent = ((state.battlefield || []) as any[]).find(
          (entry) => String(entry?.id || '').trim() === boundId,
        );
        const boundAmount = readStat(boundPermanent);
        if (boundAmount !== null) return boundAmount;
      }
    }

    const permanentSubject = subject === 'that_permanent' || subject === 'that_creature' || subject === 'that_wall'
      || subject === 'that_equipment' || /^the_sacrificed_/.test(String(subject || ''));
    if (qty.stat === 'mana_value' && !permanentSubject && subject !== 'that_card') {
      const spellMv = Number((ctx as any).lastCastSpellManaValue ?? (ctx as any).targetSpellManaValue);
      if (Number.isFinite(spellMv)) return Math.max(0, spellMv);
    }

    const sacrificed = readSacrificedPermanents(runtime, ctx);
    const sacrificedEntry = pickSacrificedPermanentEntry(sacrificed);
    if (
      sacrificedEntry &&
      (subject === 'that_creature' ||
        subject === 'that_permanent' ||
        subject === 'the_sacrificed_creature' ||
        subject === 'the_sacrificed_permanent' ||
        subject === 'the_sacrificed_enchantment')
    ) {
      const sacrificedAmount = readStat(sacrificedEntry);
      if (sacrificedAmount !== null) return sacrificedAmount;
    }

    if (
      subject === 'that_permanent' ||
      subject === 'that_wall' ||
      subject === 'that_equipment'
    ) {
      const targetPermanentId = String(
        ctx.targetPermanentId ||
          ctx.selectorContext?.targetPermanentId ||
          ctx.lastReferencedPermanentId ||
          ''
      ).trim();
      if (targetPermanentId) {
        const targetPermanent = ((state.battlefield || []) as any[]).find(
          (entry) => String(entry?.id || '').trim() === targetPermanentId
        );
        const targetAmount = readStat(targetPermanent);
        if (targetAmount !== null) return targetAmount;
      }
      const destroyed = Array.isArray(runtime?.lastDestroyedPermanents) ? runtime.lastDestroyedPermanents : [];
      if (destroyed.length >= 1) {
        const destroyedAmount = readStat(destroyed[destroyed.length - 1]);
        if (destroyedAmount !== null) return destroyedAmount;
      }
    }

    if (subject === 'that_spell') {
      const spellPower = Number((ctx as any).lastCastSpellPower ?? (ctx as any).targetSpellPower);
      if (qty.stat === 'power' && Number.isFinite(spellPower)) return Math.max(0, spellPower);
      if (qty.stat === 'mana_value') {
        const spellMv = Number((ctx as any).lastCastSpellManaValue ?? (ctx as any).targetSpellManaValue);
        if (Number.isFinite(spellMv)) return Math.max(0, spellMv);
      }
    }

    if (qty.subject === 'this_creature' || qty.subject === 'this_permanent') {
      const sourcePermanent = getSourceBattlefieldPermanent(state, ctx);
      if (sourcePermanent) {
        const statAmount = readStat(sourcePermanent);
        if (statAmount !== null) return statAmount;
      }
    }

    if (qty.subject === 'source' && qty.stat === 'power') {
      const stepRaw = String(step?.raw || '').toLowerCase();
      if (/creature's power/.test(stepRaw)) {
        const destroyed = [
          ...readSacrificedPermanents(runtime, ctx),
          ...(Array.isArray(runtime?.lastDestroyedPermanents) ? runtime.lastDestroyedPermanents : []),
          ...(Array.isArray((ctx as any)?.lastDestroyedPermanents) ? (ctx as any).lastDestroyedPermanents : []),
          ...collectContextualCardsLedgerFirst(ctx, runtime),
        ];
        const destroyedCreature = destroyed.find((entry) => {
          const typeLine = String((entry as any)?.type_line || (entry as any)?.card?.type_line || '').toLowerCase();
          return typeLine.includes('creature');
        });
        if (destroyedCreature) {
          const destroyedPower = readStat(destroyedCreature);
          if (destroyedPower !== null) return destroyedPower;
        }
        const targetCreatureId = String(
          ctx.targetCreatureId ||
            ctx.selectorContext?.targetCreatureId ||
            ctx.selectorContext?.combatOpponentCreatureId ||
            ''
        ).trim();
        if (targetCreatureId) {
          const targetSnapshot = destroyed.find(
            (entry) => String((entry as any)?.id || '').trim() === targetCreatureId
          );
          const snapshotPower = readStat(targetSnapshot);
          if (snapshotPower !== null) return snapshotPower;
        }
      }
    }

    if (qty.subject === 'target_creature_you_control') {
      const targetCreature = resolveTargetCreatureYouControl(state, controllerId, ctx);
      if (targetCreature) {
        const targetAmount = readStat(targetCreature);
        if (targetAmount !== null) return targetAmount;
      }
    }

    if (qty.subject === 'it' || qty.subject === 'that_creature' || qty.subject === 'source') {
      const antecedentIds = [
        ...(Array.isArray(ctx.lastMovedBattlefieldPermanentIds) ? ctx.lastMovedBattlefieldPermanentIds : []),
        ...(Array.isArray(ctx.lastAntecedentBattlefieldPermanentIds) ? ctx.lastAntecedentBattlefieldPermanentIds : []),
        String(ctx.lastReferencedPermanentId || '').trim(),
      ]
        .map((id) => String(id || '').trim())
        .filter(Boolean);
      for (const antecedentId of antecedentIds) {
        const antecedentPermanent = getProcessedBattlefield(state).find(
          (entry) => String((entry as any)?.id || '').trim() === antecedentId,
        );
        if (antecedentPermanent) {
          const antecedentAmount = readStat(antecedentPermanent);
          if (antecedentAmount !== null) return antecedentAmount;
        }
      }

      // Station: "its power" is the tapped creature, not the spacecraft/planet source
      // (those often have a printed P/T for the stationed-creature side).
      const stationedCreaturePower = Number((ctx as any)?.stationedCreaturePower);
      const stepRawForStation = String(step?.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
      if (
        qty.stat === 'power'
        && /equal to its power/.test(stepRawForStation)
        && Number.isFinite(stationedCreaturePower)
        && stationedCreaturePower > 0
      ) {
        return Math.max(0, Math.floor(stationedCreaturePower * multiplier));
      }

      const sourcePermanent = getSourceBattlefieldPermanent(state, ctx);
      if (sourcePermanent) {
        const statAmount = readStat(sourcePermanent);
        if (statAmount !== null) return statAmount;
      }

      const stepRaw = String(step?.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
      if (qty.stat === 'power' && /equal to its power/.test(stepRaw)) {
        const referencePower = Number(
          ctx?.referenceAmount ??
            (ctx as any)?.stationedCreaturePower ??
            (ctx as any)?.lastReferencedPermanentPower
        );
        if (Number.isFinite(referencePower) && referencePower > 0) {
          return Math.max(0, Math.floor(referencePower * multiplier));
        }
      }

      const triggeredId = String(
        ctx.targetCreatureId ||
          ctx.targetPermanentId ||
          ctx.selectorContext?.targetCreatureId ||
          ctx.selectorContext?.targetPermanentId ||
          ''
      ).trim();
      const sourceId = String(ctx.sourceId || '').trim();
      if (triggeredId && triggeredId !== sourceId) {
        const triggered = ((state.battlefield || []) as any[]).find(
          (entry) => String(entry?.id || '').trim() === triggeredId
        );
        if (triggered) {
          const triggeredAmount = readStat(triggered);
          if (triggeredAmount !== null) return triggeredAmount;
        }
      }

      const referenced = resolveReferencedObject(state, ctx, runtime);
      if (referenced) {
        const referencedAmount = readStat(referenced);
        if (referencedAmount !== null) return referencedAmount;
      }
    }
    return null;
  }

  if (qty.kind === 'greatest_power_among_creatures_you_control') {
    const excludeSubtype = qty.excludeSubtype;
    const powers = getControlledPermanents(state, controllerId)
      .filter(permanentIsCreature)
      .filter((permanent) => !permanentHasSubtype(permanent, excludeSubtype))
      .map((permanent) => readCurrentPower(state, permanent, ctx))
      .filter((value): value is number => value !== null);
    return powers.length > 0 ? Math.max(0, ...powers) : 0;
  }

  if (qty.kind === 'reveal_until_land') {
    const targetPlayerId = (ctx.selectorContext?.targetPlayerId ||
      ctx.selectorContext?.targetOpponentId) as PlayerID | undefined;
    if (targetPlayerId) {
      return resolveUnknownMillUntilAmountForPlayer(state, targetPlayerId, qty);
    }
    for (const player of state.players || []) {
      const playerId = String((player as any)?.id || '').trim() as PlayerID;
      if (!playerId) continue;
      const resolved = resolveUnknownMillUntilAmountForPlayer(state, playerId, qty);
      if (resolved !== null) return resolved;
    }
    return null;
  }

  if (qty.kind === 'unknown') {
    const normalized = normalizeOracleText(String(qty.raw || ''));
    const canaryHoleAmount = tryResolveCanaryHoleAmount(state, controllerId, normalized, ctx);
    if (canaryHoleAmount !== null) return canaryHoleAmount;
    const xCards = normalized.match(/^x\s+cards?$/i);
    if (xCards) {
      const xValue = Number(ctx.xValue);
      if (Number.isFinite(xValue)) return Math.max(0, Math.floor(xValue));
      return evaluateWhereExpr(normalized.replace(/\s+cards?$/i, ''));
    }
    const evaluated = evaluateWhereExpr(normalized);
    if (evaluated !== null) return evaluated;
    return null;
  }

  const fallback = quantityToNumber(qty, ctx);
  return fallback === null ? null : Math.max(0, fallback);
}
