// server/src/state/modules/turn-handlers/turnCombatDamageStatsPrevention.ts
// Origin parent: server/src/state/modules/turn.ts
// Cluster moved: getCombatCreatureStats, prevention color/turn helpers,
// and applyCombatDamagePreventionEffects.
// Public entry symbols: getCombatCreatureStats, applyCombatDamagePreventionEffects.
// Leaf must not import turn.ts or turn-handlers/index.ts.

import type { GameContext } from "../../context.js";
import { canDamageBePrevented } from "../game-state-effects.js";
import { calculateAllPTBonuses, calculateVariablePT, parsePT } from "../../utils.js";
import { getCurrentPowerToughness } from "../currentPowerToughness.js";
import { debug } from "../../../utils/debug.js";
import { absorbDamagePrevented, applyCombatKeywordSideEffects } from "../../../keywordSituation/keywordAbilityGapRules.js";
import { copyEncodedCipherSpells } from "../keywordPrintedResolution.js";
import { applyStaticDamagePrevention } from "../../../../../rules-engine/src/oracleIRDamagePrevention.js";

/** Small helper to prepend ISO timestamp to debug logs */
function ts() {
  return new Date().toISOString();
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function getCombatCreatureStats(ctx: GameContext, permanent: any): { power: number; toughness: number } {
  const card = permanent?.card || {};
  // Layer 7 evaluator first so combat damage matches the displayed P/T.
  const layer7 = getCurrentPowerToughness(permanent, (ctx as any)?.state);
  if (layer7) return { power: Math.max(0, layer7.power), toughness: layer7.toughness };

  if (isFiniteNumber((permanent as any)?.effectivePower) && isFiniteNumber((permanent as any)?.effectiveToughness)) {
    return {
      power: Math.max(0, Number((permanent as any).effectivePower)),
      toughness: Number((permanent as any).effectiveToughness),
    };
  }

  let basePower = parsePT((permanent as any)?.basePower);
  let baseToughness = parsePT((permanent as any)?.baseToughness);

  if (!isFiniteNumber(basePower)) {
    basePower = parsePT(card?.power);
  }
  if (!isFiniteNumber(baseToughness)) {
    baseToughness = parsePT(card?.toughness);
  }

  if (!isFiniteNumber(basePower) || !isFiniteNumber(baseToughness)) {
    const variablePT = calculateVariablePT({ ...(card || {}), controller: (permanent as any)?.controller }, (ctx as any).state);
    if (variablePT) {
      basePower = isFiniteNumber(basePower) ? basePower : variablePT.power;
      baseToughness = isFiniteNumber(baseToughness) ? baseToughness : variablePT.toughness;
    }
  }

  const plusCounters = Number((permanent as any)?.counters?.['+1/+1'] || 0);
  const minusCounters = Number((permanent as any)?.counters?.['-1/-1'] || 0);
  const counterDelta = plusCounters - minusCounters;

  let otherCounterPower = 0;
  let otherCounterToughness = 0;
  if ((permanent as any)?.counters && typeof (permanent as any).counters === 'object') {
    for (const [counterType, amountRaw] of Object.entries((permanent as any).counters)) {
      if (counterType === '+1/+1' || counterType === '-1/-1') continue;
      const counterMatch = String(counterType).match(/^([+-]?\d+)\/([+-]?\d+)$/);
      if (!counterMatch) continue;
      const amount = Number(amountRaw || 0);
      otherCounterPower += parseInt(counterMatch[1], 10) * amount;
      otherCounterToughness += parseInt(counterMatch[2], 10) * amount;
    }
  }

  const allBonuses = calculateAllPTBonuses(permanent, (ctx as any).state);
  return {
    power: Math.max(0, Number(basePower || 0) + counterDelta + otherCounterPower + allBonuses.power),
    toughness: Number(baseToughness || 0) + counterDelta + otherCounterToughness + allBonuses.toughness,
  };
}

function getCurrentTurnNumberForEffects(state: any): number {
  const currentTurn = Number(state?.turnNumber ?? state?.turn ?? 0);
  return Number.isFinite(currentTurn) ? currentTurn : 0;
}

function getSourceColorsForPrevention(sourceCard: any): string[] {
  const rawColors = Array.isArray(sourceCard?.colors)
    ? sourceCard.colors
    : Array.isArray(sourceCard?.color_identity)
      ? sourceCard.color_identity
      : [];

  return rawColors
    .map((color: any) => String(color || '').trim().toUpperCase())
    .filter(Boolean);
}

import { recordDamageReplacementMessages } from '../replacementDamageLog.js';
import { queuePreventionFollowUpsForCombatPrevention } from '../preventionFollowUpQueue.js';
import { shieldCoversRecipient } from '../../../../../rules-engine/src/damagePreventionRecipientScope.js';

export function applyCombatDamagePreventionEffects(
  ctx: GameContext,
  amount: number,
  sourceId: string,
  sourceCard: any,
  options?: { targetPlayerId?: string; targetPermanentId?: string },
): { prevented: number; remainingDamage: number } {
  const initialAmount = Math.max(0, Number(amount || 0));
  if (initialAmount <= 0) return { prevented: 0, remainingDamage: 0 };

  const state = (ctx as any).state as any;
  const finish = (prevented: number, remainingDamage: number) => {
    if (remainingDamage > 0) copyEncodedCipherSpells(state, sourceId);
    return { prevented, remainingDamage };
  };
  const absorb = absorbDamagePrevented(state, options?.targetPermanentId, initialAmount);
  applyCombatKeywordSideEffects(ctx, sourceId, options?.targetPlayerId);
  if (absorb > 0) {
    return finish(absorb, Math.max(0, initialAmount - absorb));
  }

  const targetRef = options?.targetPlayerId || options?.targetPermanentId || '';
  if (!canDamageBePrevented(ctx, sourceCard, targetRef)) {
    return finish(0, initialAmount);
  }

  const staticPrevention = applyStaticDamagePrevention(
    state,
    initialAmount,
    sourceId,
    String(options?.targetPlayerId || '').trim(),
    String(options?.targetPermanentId || '').trim(),
  );
  const afterStatic = Math.max(0, Number(staticPrevention.remaining) || 0);
  const staticPrevented = Math.max(0, initialAmount - afterStatic);
  if (staticPrevented > 0) {
    recordDamageReplacementMessages(
      state,
      staticPrevention.log.length > 0 ? [...staticPrevention.log] : [`prevented ${staticPrevented} combat damage`],
      initialAmount,
      afterStatic,
    );
  }
  if (afterStatic <= 0) return finish(staticPrevented, 0);

  const effects = Array.isArray(state?.damagePreventionEffects) ? state.damagePreventionEffects : [];
  if (effects.length === 0) return finish(staticPrevented, afterStatic);

  const currentTurn = getCurrentTurnNumberForEffects(state);
  const normalizedSourceId = String(sourceId || '').trim();
  const targetPlayerId = String(options?.targetPlayerId || '').trim();
  const targetPermanentId = String(options?.targetPermanentId || '').trim();
  const sourceColors = getSourceColorsForPrevention(sourceCard);

  for (const effect of effects) {
    const targetSourceId = String(effect?.targetSourceId || '').trim();
    if (targetSourceId !== '*' && targetSourceId !== normalizedSourceId) continue;

    // Single recipient, or "you and/or permanents you control".
    if (!shieldCoversRecipient(state, effect, targetPlayerId, targetPermanentId)) continue;

    const expiresAtTurn = Number(effect?.expiresAtTurn);
    if (Number.isFinite(expiresAtTurn) && expiresAtTurn !== currentTurn) continue;

    const requiredColors = Array.isArray(effect?.colors)
      ? effect.colors.map((color: any) => String(color || '').trim().toUpperCase()).filter(Boolean)
      : [];
    if (requiredColors.length > 0 && !requiredColors.some((color: string) => sourceColors.includes(color))) continue;
    if (effect?.unblockedOnly === true) {
      const sourcePermanent = (Array.isArray(state?.battlefield) ? state.battlefield : []).find(
        (perm: any) => String(perm?.id || '').trim() === normalizedSourceId,
      );
      const attacking = sourcePermanent?.attacking;
      const blockedBy = sourcePermanent?.blockedBy;
      if (!attacking || (Array.isArray(blockedBy) && blockedBy.length > 0)) continue;
    }

    const capTo = Number(effect?.capTo);
    const hasCap = Number.isFinite(capTo);
    const remainingAmount = Number(effect?.remainingAmount);
    const hasFiniteShield = Number.isFinite(remainingAmount);
    const prevented = hasCap
      ? Math.max(0, afterStatic - Math.min(afterStatic, Math.max(0, capTo)))
      : hasFiniteShield ? Math.min(afterStatic, Math.max(0, remainingAmount)) : afterStatic;
    if (!hasCap && prevented <= 0) continue;

    if (effect?.consumeOnUse === true) {
      state.damagePreventionEffects = effects.filter((entry: any) => String(entry?.id || '') !== String(effect?.id || ''));
    } else if (hasFiniteShield) {
      const nextRemaining = Math.max(0, remainingAmount - prevented);
      state.damagePreventionEffects = effects.flatMap((entry: any) => {
        if (String(entry?.id || '') !== String(effect?.id || '')) return [entry];
        return nextRemaining > 0 ? [{ ...entry, remainingAmount: nextRemaining }] : [];
      });
    }

    debug(2, `${ts()} [dealCombatDamage] Prevented ${prevented} combat damage from ${normalizedSourceId || sourceCard?.name || 'source'}`);
    if (prevented > 0) {
      const by = String(effect?.sourceName || effect?.source || '').trim();
      recordDamageReplacementMessages(state, [`${by ? `${by}: ` : ''}prevented ${prevented} combat damage from ${sourceCard?.name || 'source'}`], afterStatic, Math.max(0, afterStatic - prevented));
      const sourcePermanent = (Array.isArray(state?.battlefield) ? state.battlefield : []).find(
        (perm: any) => String(perm?.id || '').trim() === normalizedSourceId,
      );
      queuePreventionFollowUpsForCombatPrevention(ctx, state, effect, prevented, {
        damageSourceId: normalizedSourceId || undefined,
        damageSourceColors: sourceColors,
        damageSourceControllerId: String(sourcePermanent?.controller || sourceCard?.controller || '').trim() || undefined,
      });
    }
    return finish(staticPrevented + prevented, Math.max(0, afterStatic - prevented));
  }

  return finish(staticPrevented, afterStatic);
}
