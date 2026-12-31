// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: resolveExiledCreatureCountThisWay, resolveNonlandDiscardedCountThisWay,
// resolveAddCounterAmount.
// Public entry: resolveAddCounterAmount.

import { readFilterPower } from './oracleIRFilterPowerToughness';
import type { GameState, PlayerID, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { RecentBattlefieldRuntime } from './oracleIRExecutorBattlefieldStepTypes';
import { readCharacteristicNumber } from './oracleIRExecutorBattlefieldCharacteristicNumber';
import { permanentMatchesType } from './oracleIRExecutorBattlefieldOps';
import {
  getCardManaValue,
  getCardTypeLineLower,
  quantityToNumber,
  resolveVotesReceivedQuantity,
} from './oracleIRExecutorPlayerUtils';
import { resolveDestroyedThisWayAmount } from './oracleIRExecutorDestroyedThisWayAmount';
import { resolveOracleQuantity } from './oracleIRExecutorResolveQuantity';
import { readCurrentPower, readCurrentToughness } from './oracleIRExecutorCurrentPowerToughness';
import { readBoundCreaturePower } from './oracleIRExecutorZoneObjectLookup';
import { findAntecedentStepIndex } from './oracleIRStepLedger';
import { resolveThisWayAntecedentStepIndex } from './oracleIRThisWayBinding';
import {
  resolveCreatureCountExiledThisWay,
  resolveNonlandCountDiscardedThisWay,
} from './oracleIRThisWayResolver';

export function resolveExiledCreatureCountThisWay(
  ctx: OracleIRExecutionContext | undefined,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  runtime?: RecentBattlefieldRuntime,
): number | null {
  if (ctx?.stepLedger?.size) {
    const antecedentStepIndex = resolveThisWayAntecedentStepIndex(ctx, step, 'exile');
    if (antecedentStepIndex != null && ctx.stepLedger.has(antecedentStepIndex)) {
      return resolveCreatureCountExiledThisWay(ctx, antecedentStepIndex);
    }
    if (ctx.currentStepIndex != null) {
      const fallbackAntecedent = findAntecedentStepIndex(ctx.appliedStepKinds, 'exile', ctx.currentStepIndex);
      if (fallbackAntecedent != null && ctx.stepLedger.has(fallbackAntecedent)) {
        return resolveCreatureCountExiledThisWay(ctx, fallbackAntecedent);
      }
    }
  }
  const exiledCards = Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards : [];
  const creatureCount = exiledCards.filter((card: any) => getCardTypeLineLower(card).includes('creature')).length;
  if (creatureCount > 0) return creatureCount;
  const exiledCount = Number(runtime?.lastExiledCardCount);
  if (Number.isFinite(exiledCount) && exiledCount > 0) return Math.max(0, Math.floor(exiledCount));
  return null;
}

function uniqueCards(cards: readonly any[] | undefined): any[] {
  if (!Array.isArray(cards) || cards.length === 0) return [];
  const out: any[] = [];
  const seen = new Set<string>();
  for (const card of cards) {
    const id = String(card?.id || card?.card?.id || '').trim();
    const key = id || `${card?.name || card?.card?.name || ''}|${card?.power ?? ''}|${card?.toughness ?? ''}`;
    if (!key || key === '||' || seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out;
}

/** Cards the antecedent exiled. A same-run move_zone to exile is also recorded as lastMovedCards. */
function exiledStatCards(
  ctx: OracleIRExecutionContext | undefined,
  runtime: RecentBattlefieldRuntime | undefined,
): any[] {
  const exiled = uniqueCards([
    ...(Array.isArray(ctx?.lastExiledCards) ? ctx.lastExiledCards : []),
    ...(Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards : []),
  ]);
  if (exiled.length > 0) return exiled;
  return uniqueCards(runtime?.lastMovedCards);
}

function pickExiledStatCard(cards: readonly any[], creatureOnly: boolean): any | undefined {
  const creatures = cards.filter((card) => (
    getCardTypeLineLower(card).includes('creature') || getCardTypeLineLower(card?.card).includes('creature')
  ));
  const pool = creatureOnly ? creatures : cards;
  if (pool.length === 1) return pool[0];
  if (!creatureOnly && creatures.length === 1) return creatures[0];
  return undefined;
}

function resolveNonlandDiscardedCountThisWay(
  ctx: OracleIRExecutionContext | undefined,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  runtime?: RecentBattlefieldRuntime,
): number | null {
  if (ctx?.stepLedger?.size) {
    const antecedentStepIndex = resolveThisWayAntecedentStepIndex(ctx, step, 'discard');
    if (antecedentStepIndex != null && ctx.stepLedger.has(antecedentStepIndex)) {
      return resolveNonlandCountDiscardedThisWay(ctx, antecedentStepIndex);
    }
    if (ctx.currentStepIndex != null) {
      const fallbackAntecedent = findAntecedentStepIndex(ctx.appliedStepKinds, 'discard', ctx.currentStepIndex);
      if (fallbackAntecedent != null && ctx.stepLedger.has(fallbackAntecedent)) {
        return resolveNonlandCountDiscardedThisWay(ctx, fallbackAntecedent);
      }
    }
  }
  const discardedCards = Array.isArray(runtime?.lastDiscardedCards) ? runtime.lastDiscardedCards : [];
  if (discardedCards.length > 0) {
    return discardedCards.filter((card: any) => !getCardTypeLineLower(card).includes('land')).length;
  }
  return null;
}

export function resolveAddCounterAmount(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'add_counter' }>,
  ctx?: OracleIRExecutionContext,
  runtime?: RecentBattlefieldRuntime
): number | null {
  if (/\bthat many\b/i.test(String(step.raw || '')) && /\bcounter/i.test(String(step.raw || ''))) {
    const rollerId = String(ctx?.controllerId || '').trim();
    const perPlayer = (state as any)?.lastDieRollByPlayer?.[rollerId];
    const globalLast = (state as any)?.lastDieRoll;
    const sameRoller = !globalLast?.playerId || String(globalLast.playerId) === rollerId;
    const roll = Number(perPlayer?.result ?? (sameRoller ? globalLast?.result : NaN));
    if (Number.isFinite(roll) && roll > 0) return Math.floor(roll);
  }

  if (/amount of \{s\} spent to cast this spell/i.test(String(step.raw || ''))) {
    const snowSpent = Number((ctx as any)?.snowManaSpent ?? (ctx as any)?.referenceAmount ?? ctx?.xValue);
    if (Number.isFinite(snowSpent) && snowSpent > 0) return Math.floor(snowSpent);
  }

  if (/amount of snow mana spent to cast this spell/i.test(String(step.raw || ''))) {
    const snowSpent = Number((ctx as any)?.snowManaSpent ?? (ctx as any)?.referenceAmount ?? ctx?.xValue);
    if (Number.isFinite(snowSpent) && snowSpent > 0) return Math.floor(snowSpent);
  }

  if (/\bfor each \{e\} paid this way\b/i.test(String(step.raw || ''))) {
    const energyPaid = Number(ctx?.referenceAmount ?? ctx?.xValue ?? (ctx as any)?.energyPaidThisWay);
    if (Number.isFinite(energyPaid) && energyPaid > 0) return Math.floor(energyPaid);
  }

  if (/\bequal to the result\b/i.test(String(step.raw || ''))) {
    const resultValue = Number(ctx?.referenceAmount ?? ctx?.xValue ?? 1);
    if (Number.isFinite(resultValue)) return Math.max(0, Math.floor(resultValue));
  }

  if (/\bfor each creature card exiled this way\b/i.test(String(step.raw || ''))) {
    const creatureCount = resolveExiledCreatureCountThisWay(ctx, step, runtime);
    if (creatureCount !== null) return creatureCount;
  }

  if (
    /\bcreature cards milled this way\b/i.test(String(step.raw || ''))
    || /\bfor each creature card milled this way\b/i.test(String(step.raw || ''))
    || /creature cards milled this way/i.test(String((step.amount as { raw?: string } | undefined)?.raw || ''))
  ) {
    const milled = [
      ...(Array.isArray((runtime as { lastMilledCards?: readonly unknown[] } | undefined)?.lastMilledCards)
        ? ((runtime as { lastMilledCards?: readonly unknown[] }).lastMilledCards as unknown[])
        : []),
      ...(Array.isArray(ctx?.lastMilledCards) ? ctx.lastMilledCards : []),
    ];
    const seen = new Set<string>();
    let creatureCount = 0;
    for (const card of milled) {
      const id = String((card as { id?: string })?.id || '').trim();
      if (id) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      if (getCardTypeLineLower(card).includes('creature')) creatureCount += 1;
    }
    return creatureCount;
  }

  if (step.amount.kind === 'greatest_power_among_other_creatures_you_control') {
    const sourceId = String(ctx?.sourceId || '').trim();
    const controllerId = String(ctx?.controllerId || '').trim();
    const powers = ((state.battlefield || []) as BattlefieldPermanent[])
      .filter((perm: any) => String(perm?.controller || '').trim() === controllerId)
      .filter((perm: any) => String(perm?.id || '').trim() !== sourceId)
      .filter((perm: any) => permanentMatchesType(perm, 'creature'))
      .map((perm: any) => readFilterPower(perm, state) ?? readCharacteristicNumber(perm?.effectivePower, perm?.basePower, perm?.card?.power, perm?.power) ?? 0);
    return powers.length > 0 ? Math.max(0, ...powers) : 0;
  }

  if (step.amount.kind === 'votes_for_choice') {
    const choice = String((step.amount as any).choice || '').trim().toLowerCase();
    const multiplier = Math.max(1, Number((step.amount as any).multiplier) || 1);
    const voteCount = Number(
      (state as any)?.lastVoteResults?.[choice] ??
        (state as any)?.voteResults?.[choice] ??
        ctx?.referenceAmount ??
        1
    );
    if (Number.isFinite(voteCount) && voteCount > 0) {
      return Math.max(0, Math.floor(voteCount * multiplier));
    }
    return multiplier;
  }

  if (step.amount.kind === 'votes_received') {
    const controllerId = String(ctx?.controllerId || '').trim();
    return resolveVotesReceivedQuantity(state, controllerId, step.amount as any);
  }

  const controllerId = String(ctx?.controllerId || '').trim() as PlayerID;
  if (controllerId && ctx) {
    const stepWhereX = (step as { whereX?: { kind: 'where'; raw: string } }).whereX;
    const whereXMatch = String(step.raw || '').match(/\bwhere x is (.+?)(?:[.,]|$)/i);
    const whereX =
      stepWhereX?.kind === 'where'
        ? stepWhereX
        : whereXMatch
          ? { kind: 'where' as const, raw: String(whereXMatch[1] || '').trim() }
          : undefined;
    if (whereX) {
      const whereRawNorm = String(whereX.raw || '').replace(/[’']/g, "'").trim().toLowerCase();
      const selfStatMatch = whereRawNorm.match(/^(?:its|this (?:creature|permanent)'s) (power|toughness)$/);
      if (selfStatMatch) {
        const refId = String(ctx.sourceId || ctx.targetCreatureId || ctx.targetPermanentId || '').trim();
        const refPerm = refId
          ? ((state.battlefield || []) as any[]).find((p) => String(p?.id || '').trim() === refId)
          : undefined;
        if (refPerm) {
          const stat = selfStatMatch[1] === 'toughness' ? 'toughness' : 'power';
          const currentVal = stat === 'toughness'
            ? readCurrentToughness(state, refPerm, ctx)
            : readCurrentPower(state, refPerm, ctx);
          if (currentVal !== null && Number.isFinite(currentVal)) {
            const plus = Math.max(0, Number(refPerm?.counters?.['+1/+1']) || 0);
            const minus = Math.max(0, Number(refPerm?.counters?.['-1/-1']) || 0);
            const base = Number(refPerm?.[stat] ?? refPerm?.card?.[stat]);
            const withCounters = Number.isFinite(base) ? base + plus - minus : currentVal;
            return Math.max(0, Math.floor(Math.max(currentVal, withCounters)));
          }
        }
      }
      const resolvedQuantity = resolveOracleQuantity(state, controllerId, step.amount, ctx, {
        runtime,
        whereX,
        step,
      });
      if (resolvedQuantity !== null) return resolvedQuantity;
    }
    if (/amount of \{s\} spent to cast this spell/i.test(String(step.raw || ''))) {
      const snowSpent = Number((ctx as any).snowManaSpent ?? (ctx as any).referenceAmount ?? ctx.xValue);
      if (Number.isFinite(snowSpent) && snowSpent > 0) return Math.floor(snowSpent);
    }
  }

  const rawLowerEarly = String(step.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  if (/power of the creature exiled this way/i.test(rawLowerEarly)) {
    const exiledCards = [
      ...(Array.isArray(ctx?.lastExiledCards) ? ctx.lastExiledCards : []),
      ...(Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards : []),
    ];
    const exiledCreature = exiledCards.find((card: any) => getCardTypeLineLower(card).includes('creature'));
    if (exiledCreature) {
      const power = readCharacteristicNumber(
        (exiledCreature as any)?.power,
        (exiledCreature as any)?.card?.power,
        (exiledCreature as any)?.basePower
      );
      if (power !== undefined) return Math.max(0, power);
    }
    const referencePower = Number(ctx?.referenceAmount ?? ctx?.xValue);
    if (Number.isFinite(referencePower) && referencePower > 0) return Math.floor(referencePower);
  }

  if (/equal to the difference/i.test(rawLowerEarly)) {
    const difference = Number(ctx?.referenceAmount ?? ctx?.xValue);
    if (Number.isFinite(difference)) return Math.max(0, Math.floor(difference));
  }

  if (/\{e\} paid this way/i.test(rawLowerEarly)) {
    const energyPaid = Number(ctx?.referenceAmount ?? ctx?.xValue ?? (ctx as any)?.energyPaidThisWay);
    if (Number.isFinite(energyPaid) && energyPaid > 0) return Math.floor(energyPaid);
  }

  if (step.amount.kind === 'reference_amount') {
    const referenceRaw = String(step.amount.raw || '').toLowerCase();
    if (/that creature's power/.test(referenceRaw)) {
      const boundPower = ctx ? readBoundCreaturePower(state, ctx) : null;
      if (boundPower !== null) return boundPower;
    }
    if (referenceRaw === 'twice that many') {
      const runtimeAmount = Number((runtime as { lastReferenceAmount?: number } | undefined)?.lastReferenceAmount);
      const ctxAmount = Number((ctx as { lastReferenceAmount?: number } | undefined)?.lastReferenceAmount ?? ctx?.referenceAmount ?? (ctx as any)?.countersRemovedThisWay);
      const amount = Number.isFinite(runtimeAmount) ? runtimeAmount : ctxAmount;
      if (Number.isFinite(amount)) return Math.max(0, Math.floor(amount * 2));
    }
    if (/creature cards? exiled this way/.test(referenceRaw)) {
      const creatureCount = resolveExiledCreatureCountThisWay(ctx, step, runtime);
      if (creatureCount !== null) return creatureCount;
    }

    const controllerIdForReference = String(ctx?.controllerId || '').trim() as PlayerID;
    if (controllerIdForReference && ctx) {
      const resolvedReferenceAmount = resolveOracleQuantity(
        state,
        controllerIdForReference,
        step.amount,
        ctx,
        { runtime, step },
      );
      if (resolvedReferenceAmount !== null) return resolvedReferenceAmount;
    }
  }

  const rawLower = String(step.raw || '').toLowerCase();
  if (/for each sprout vote/.test(rawLower)) {
    const voteCount = Number((state as any)?.lastVoteResults?.sprout ?? (state as any)?.voteResults?.sprout ?? ctx?.referenceAmount);
    if (Number.isFinite(voteCount) && voteCount > 0) return Math.max(0, Math.floor(voteCount * 2));
    return 2;
  }

  if (/for each strength vote/.test(rawLower)) {
    const voteCount = Number((state as any)?.lastVoteResults?.strength ?? (state as any)?.voteResults?.strength ?? ctx?.referenceAmount);
    if (Number.isFinite(voteCount) && voteCount > 0) return Math.max(0, Math.floor(voteCount));
    return 1;
  }

  if (/growth counters on this enchantment/.test(rawLower)) {
    const sourceId = String(ctx?.sourceId || '').trim();
    const sourcePermanent = sourceId
      ? ((state.battlefield || []) as BattlefieldPermanent[]).find(
          (perm: any) => String(perm?.id || '').trim() === sourceId
        )
      : undefined;
    const growthCount = Number(((sourcePermanent as any)?.counters || {}).growth ?? ctx?.referenceAmount ?? 3);
    if (Number.isFinite(growthCount) && growthCount > 0) return Math.max(0, Math.floor(growthCount));
  }

  if (/number of \+1\/\+1 counters on this creature/.test(rawLower)) {
    const sourceId = String(ctx?.sourceId || '').trim();
    const sourcePermanent = sourceId
      ? ((state.battlefield || []) as BattlefieldPermanent[]).find(
          (perm: any) => String(perm?.id || '').trim() === sourceId
        )
      : undefined;
    const plusOneCount = Number(((sourcePermanent as any)?.counters || {})['+1/+1'] ?? ctx?.referenceAmount ?? 2);
    if (Number.isFinite(plusOneCount) && plusOneCount > 0) return Math.max(0, Math.floor(plusOneCount));
  }

  if (/number of cards looked at while scrying this way/.test(rawLower)) {
    return Math.max(0, Number(ctx?.referenceAmount ?? 2));
  }

  if (/total power of creatures goaded this way/.test(rawLower)) {
    return Math.max(0, Number(ctx?.referenceAmount ?? 6));
  }

  if (/number of cards looked at while scrying this way/.test(rawLower)) {
    return Math.max(0, Number(ctx?.referenceAmount ?? 2));
  }

  if (step.amount.kind === 'number' && step.amount.value === 1) {
    const raw = rawLower;
    if (/for each creature card exiled this way/.test(raw)) {
      const creatureCount = resolveExiledCreatureCountThisWay(ctx, step, runtime);
      if (creatureCount !== null) return creatureCount;
    }
  }

  if (ctx) {
    const forEachDestroyed = rawLower.match(
      /for each (.+?) (?:that died|that (?:were|was) destroyed|destroyed|died) this way/,
    );
    if (forEachDestroyed) {
      const destroyedCount = resolveDestroyedThisWayAmount(
        `the number of ${String(forEachDestroyed[1] || '').trim()} destroyed this way`,
        ctx,
        runtime,
        step,
      );
      if (destroyedCount !== null) return destroyedCount;
    }
  }

  if (controllerId && ctx) {
    const resolvedQuantity = resolveOracleQuantity(state, controllerId, step.amount, ctx, { runtime, step });
    if (resolvedQuantity !== null) return resolvedQuantity;
  }

  const numericAmount = quantityToNumber(step.amount, ctx);
  if (numericAmount !== null) return numericAmount;
  if (step.amount.kind !== 'x') return null;

  const raw = String(step.raw || '').replace(/\u2019/g, "'").trim().toLowerCase();
  const exiledStat = raw.match(
    /\bwhere x is (?:the exiled (?:card|creature)'s|that (?:card|creature)'s|its|this card's) (power|toughness|mana value)\b/,
  );
  if (exiledStat) {
    const statCard = pickExiledStatCard(exiledStatCards(ctx, runtime), /exiled creature/.test(raw));
    if (statCard) {
      const stat = exiledStat[1];
      if (stat === 'mana value') {
        const manaValue = getCardManaValue(statCard?.card || statCard);
        if (manaValue !== null) return Math.max(0, manaValue);
      } else {
        const printed = stat === 'power'
          ? readCharacteristicNumber((statCard as any)?.power, (statCard as any)?.card?.power, (statCard as any)?.basePower)
          : readCharacteristicNumber((statCard as any)?.toughness, (statCard as any)?.card?.toughness, (statCard as any)?.baseToughness);
        if (printed !== undefined) return Math.max(0, printed);
      }
    }
  }

  if (/\bwhere x is the number of nonland cards discarded this way\b/.test(raw)) {
    const nonlandCount = resolveNonlandDiscardedCountThisWay(ctx, step, runtime);
    if (nonlandCount !== null) return Math.max(0, nonlandCount);
  }

  return Math.max(
    0,
    Array.isArray(runtime?.lastCreatedTokenIds)
      ? runtime.lastCreatedTokenIds.map(id => String(id || '').trim()).filter(Boolean).length
      : 0
  );
}

