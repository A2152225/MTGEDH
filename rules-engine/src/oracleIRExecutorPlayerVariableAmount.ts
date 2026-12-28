// Extracted from oracleIRExecutorPlayerStepHandlers.ts.
// Cluster: resolveVariableAmount.
// Public entries: resolveVariableAmount.

import type { GameState, PlayerID } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { readSourceLastKnownStat } from './oracleIRExecutorSourceLastKnown';
import { resolveSingleCreatureTargetId } from './oracleIRExecutorCreatureStepUtils';
import type { ModifyPtRuntime } from './oracleIRExecutorModifyPtStepHandlers';
import {
  getCardManaValue,
  normalizeOracleText,
  quantityToNumber,
} from './oracleIRExecutorPlayerUtils';
import { resolveControllerSpellCastCountThisTurn } from './oracleIRExecutorResolveQuantity';
import { sumManaValueOfReferencedCards } from './oracleIRExecutorReferencedCardsManaValue';
import { tryResolveExtendedQuantity } from './oracleIRExecutorQuantityExtensions';

export function resolveVariableAmount(
  state: GameState,
  controllerId: PlayerID,
  amount: Extract<OracleEffectStep, { kind: 'gain_life' | 'lose_life' }>['amount'],
  ctx: OracleIRExecutionContext,
  runtime: ModifyPtRuntime | undefined,
  evaluateWhereX?: (
    state: GameState,
    controllerId: PlayerID,
    whereRaw: string,
    targetCreatureId?: string,
    ctx?: OracleIRExecutionContext,
    runtime?: ModifyPtRuntime
  ) => number | null
): number | null {
  const readFinite = (value: unknown): number | null => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  };

  const readObjectStat = (entry: any, stat: 'power' | 'toughness' | 'mana_value'): number | null => {
    if (stat === 'mana_value') {
      return getCardManaValue(entry);
    }

    return stat === 'power'
      ? readFinite(entry?.effectivePower ?? entry?.power ?? entry?.basePower ?? entry?.card?.power)
      : readFinite(entry?.effectiveToughness ?? entry?.toughness ?? entry?.baseToughness ?? entry?.card?.toughness);
  };

  if (amount.kind === 'reference_amount') {
    const theirManaValue = normalizeOracleText(String(amount.raw || ''));
    if (theirManaValue === 'their total mana value' || theirManaValue === 'the total mana value of those cards') {
      return sumManaValueOfReferencedCards(state, ctx, runtime);
    }
    if (theirManaValue === 'your starting life total' || theirManaValue === 'starting life total') {
      return Math.max(0, Math.floor(Number((state as any).startingLife ?? 40)));
    }
  }

  const numericAmount = quantityToNumber(amount, ctx);
  if (numericAmount !== null) return numericAmount;
  if (amount.kind === 'x') {
    const xValue = Number(ctx?.xValue);
    return Number.isFinite(xValue) ? Math.max(0, Math.floor(xValue)) : null;
  }
  if (amount.kind === 'unknown' || amount.kind === 'reference_amount') {
    const rawExt = normalizeOracleText(String((amount as any)?.raw || ''));
    if (rawExt && rawExt !== 'that many' && rawExt !== 'that much') {
      const earlyExt = tryResolveExtendedQuantity(state, controllerId, rawExt, ctx, runtime as any);
      if (earlyExt !== null) return earlyExt;
    }
  }
  if (amount.kind === 'unknown') {
    const normalized = normalizeOracleText(String(amount.raw || ''));
    const spellsCastMatch = normalized.match(/^(?:(\d+)\s+(?:life\s+)?)?for each spells? (?:you(?:'ve| have)?|you) cast this turn$/i);
    if (spellsCastMatch) {
      const multiplier = Number(spellsCastMatch[1] || 1);
      const castCount = resolveControllerSpellCastCountThisTurn(state, controllerId, ctx.spellCastCountThisTurn);
      if (castCount !== null && Number.isFinite(multiplier)) return Math.max(0, castCount * Math.max(0, multiplier));
    }
  }
  if (amount.kind === 'reference_amount') {
    const normalized = normalizeOracleText(String(amount.raw || ''));
    const spellsCastMatch = normalized.match(/^(?:(\d+)\s+(?:life\s+)?)?for each spells? (?:you(?:'ve| have)?|you) cast this turn$|^the number of spells? (?:you(?:'ve| have)?|you) cast this turn$/i);
    if (spellsCastMatch) {
      const multiplier = Number(spellsCastMatch[1] || 1);
      const castCount = resolveControllerSpellCastCountThisTurn(state, controllerId, ctx.spellCastCountThisTurn);
      if (castCount !== null && Number.isFinite(multiplier)) return Math.max(0, castCount * Math.max(0, multiplier));
    }
    if (/^that (?:creature )?cards? toughness$/.test(normalized.replace(/'/g, ''))) {
      const discarded = [
        ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime.lastDiscardedCards : []),
        ...(Array.isArray(ctx.lastDiscardedCards) ? ctx.lastDiscardedCards : []),
      ];
      const latest = discarded.length > 0 ? discarded[discarded.length - 1] : undefined;
      const direct = latest ? readObjectStat(latest, 'toughness') : null;
      if (direct !== null) return direct;
      const wantedId = String(latest?.id || '').trim();
      const zones = (Array.isArray(state.players) ? state.players : []).flatMap((player: any) => [
        ...(Array.isArray(player?.graveyard) ? player.graveyard : []),
        ...(Array.isArray(player?.hand) ? player.hand : []),
      ]);
      const live = wantedId
        ? zones.find((card: any) => String(card?.id || '').trim() === wantedId)
        : zones.filter((card: any) => card?.putIntoGraveyardTurn != null).slice(-1)[0];
      const fromZone = readObjectStat(live, 'toughness');
      if (fromZone !== null) return fromZone;
      return null;
    }
    const runtimeAmount = Number(runtime?.lastReferenceAmount);
    if (Number.isFinite(runtimeAmount)) return Math.max(0, runtimeAmount);
    if (normalized === 'that much' || normalized === 'that much life') {
      const moved = Array.isArray(runtime?.lastMovedCards) && runtime.lastMovedCards.length > 0
        ? runtime.lastMovedCards
        : (Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []);
      if (moved.length > 0) {
        const manaValue = getCardManaValue(moved[moved.length - 1]);
        if (manaValue !== null) return manaValue;
      }
    }
    if (normalized === 'the high bid') {
      const referenceAmount = Number(ctx.referenceAmount);
      return Number.isFinite(referenceAmount) ? Math.max(0, referenceAmount) : 2;
    }
    if (/that card'?s mana value/i.test(normalized)) {
      const contextualCards = [
        ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
        ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
        ...(Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : []),
        ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime.lastDiscardedCards : []),
      ];
      if (contextualCards.length > 0) {
        const manaValue = getCardManaValue(contextualCards[contextualCards.length - 1]);
        if (manaValue !== null) return manaValue;
      }
    }
    if (/the sacrificed enchantment'?s mana value/i.test(normalized)) {
      const sacrificed = Array.isArray(runtime?.lastSacrificedPermanents) ? runtime.lastSacrificedPermanents : [];
      if (sacrificed.length === 1) {
        const manaValue = getCardManaValue(sacrificed[0]);
        if (manaValue !== null) return manaValue;
      }
    }
    if (/the milled card'?s mana value/i.test(normalized)) {
      const milled = [
        ...(Array.isArray((ctx as any).lastMilledCards) ? (ctx as any).lastMilledCards : []),
        ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
        ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ];
      if (milled.length > 0) {
        const manaValue = getCardManaValue(milled[milled.length - 1]);
        if (manaValue !== null) return manaValue;
      }
    }
    if (evaluateWhereX) {
      const evaluated = evaluateWhereX(state, controllerId, `X is ${normalized}`, undefined, ctx, runtime);
      if (evaluated !== null) return Math.max(0, evaluated);
    }
    return null;
  }
  if (amount.kind === 'object_stat') {
    const sacrificed = Array.isArray(runtime?.lastSacrificedPermanents) ? runtime.lastSacrificedPermanents : [];
    if (
      sacrificed.length >= 1 &&
      amount.subject === 'the_sacrificed_permanent'
    ) {
      const sacrificedAmount = readObjectStat(sacrificed[sacrificed.length - 1], amount.stat);
      if (sacrificedAmount !== null) return sacrificedAmount;
    }
    if (sacrificed.length === 1 && (amount.subject === 'that_creature' || amount.subject === 'the_sacrificed_creature')) {
      const sacrificedAmount = readObjectStat(sacrificed[0], amount.stat);
      if (sacrificedAmount !== null) return sacrificedAmount;
    }

    const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
    const exiled = Array.isArray(runtime?.lastExiledCards) ? runtime.lastExiledCards : [];
    const destroyed = [
      ...(Array.isArray(runtime?.lastDestroyedPermanents) ? runtime.lastDestroyedPermanents : []),
      ...(Array.isArray((ctx as unknown as { lastDestroyedPermanents?: readonly unknown[] }).lastDestroyedPermanents)
        ? (ctx as unknown as { lastDestroyedPermanents: readonly unknown[] }).lastDestroyedPermanents
        : []),
    ];
    const contextualCards = [
      ...moved,
      ...exiled,
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ...destroyed,
    ];
    if (
      contextualCards.length >= 1
      && (amount.subject === 'that_permanent' || amount.subject === 'that_artifact')
    ) {
      const wanted = new Set(
        [
          String(ctx.targetPermanentId || '').trim(),
          String((ctx.selectorContext as { targetPermanentId?: string } | undefined)?.targetPermanentId || '').trim(),
          ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
        ].map((id) => String(id || '').trim()).filter(Boolean),
      );
      const idOf = (card: any) => String(card?.id || card?.card?.id || card?.permanentId || '').trim();
      const typeOf = (card: any) => String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      const matched = wanted.size > 0
        ? [...contextualCards].reverse().find((card: any) => wanted.has(idOf(card)))
        : undefined;
      const creature = [...contextualCards].reverse().find((card: any) => typeOf(card).includes('creature'));
      const chosen = matched || creature || [...contextualCards].reverse()[0];
      const matchedAmount = chosen ? readObjectStat(chosen, amount.stat) : null;
      if (matchedAmount !== null) return matchedAmount;
    }
    if (contextualCards.length >= 1 && (amount.subject === 'it' || amount.subject === 'that_card' || amount.subject === 'that_creature')) {
      for (let index = contextualCards.length - 1; index >= 0; index -= 1) {
        const contextualAmount = readObjectStat(contextualCards[index], amount.stat);
        if (contextualAmount !== null) return contextualAmount;
      }
    }
    if (moved.length === 1 && (amount.subject === 'it' || amount.subject === 'that_card' || amount.subject === 'that_creature')) {
      const movedAmount = readObjectStat(moved[0], amount.stat);
      if (movedAmount !== null) return movedAmount;
    }

    if (amount.subject === 'it' || amount.subject === 'this_creature' || amount.subject === 'this_permanent' || amount.subject === 'source') {
      const lastKnownAmount = readSourceLastKnownStat(state, ctx, amount.stat);
      if (lastKnownAmount !== null) return lastKnownAmount;
      const sourceId = String(ctx.sourceId || '').trim();
      const liveSource = sourceId
        ? ((state.battlefield || []) as any[]).find((permanent) => String(permanent?.id || '').trim() === sourceId)
        : null;
      const liveAmount = liveSource ? readObjectStat(liveSource, amount.stat) : null;
      if (liveAmount !== null) return liveAmount;
    }

    if (amount.subject === 'it' || amount.subject === 'that_creature') {
      const targetCreatureId = resolveSingleCreatureTargetId(
        state,
        { kind: 'raw', text: amount.subject === 'that_creature' ? 'that creature' : 'it' },
        ctx
      );
      if (targetCreatureId) {
        const targetCreature = (state.battlefield || []).find(
          (entry: any) => String(entry?.id || '').trim() === String(targetCreatureId || '').trim()
        );
        const targetAmount = readObjectStat(targetCreature, amount.stat);
        if (targetAmount !== null) return targetAmount;
      }
    }

    if (contextualCards.length === 0 && amount.stat === 'mana_value' && amount.subject === 'that_card') {
      // The card this refers to was not moved (an illegal copied target). Life equal to
      // its mana value is zero, and the step must not stay an unknown amount.
      return 0;
    }

    return null;
  }
  if (amount.kind !== 'unknown' || !evaluateWhereX) return null;

  const raw = String(amount.raw || '').trim().replace(/^equal to\s+/i, '').trim();
  if (!raw) return null;

  const evaluated = evaluateWhereX(state, controllerId, `X is ${raw}`, undefined, ctx, runtime);
  if (evaluated !== null) return evaluated;

  const sacrificed = Array.isArray(runtime?.lastSacrificedPermanents) ? runtime.lastSacrificedPermanents : [];
  if (sacrificed.length === 1) {
    const snapshot = sacrificed[0] as any;
    const lowerRaw = raw.toLowerCase();
    if (/^(?:the sacrificed|that) creature's power$/.test(lowerRaw)) return readFinite(snapshot?.power);
    if (/^(?:the sacrificed|that) creature's toughness$/.test(lowerRaw)) return readFinite(snapshot?.toughness);
    if (/^(?:the sacrificed|that) creature's mana value$/.test(lowerRaw)) return readFinite(snapshot?.manaValue);
  }

  const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
  const contextualMoved = [
    ...moved,
    ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
    ...(Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : []),
  ];
  if (contextualMoved.length >= 1) {
    const lowerRaw = raw.toLowerCase();
    const latest = contextualMoved[contextualMoved.length - 1];
    const manaValue = getCardManaValue(latest);
    if (manaValue !== null && /^(?:its|that card's|that creature's) mana value$/.test(lowerRaw)) {
      return manaValue;
    }
  }
  if (moved.length === 1) {
    const lowerRaw = raw.toLowerCase();
    const manaValue = getCardManaValue(moved[0]);
    if (manaValue !== null && /^(?:its|that card's|that creature's) mana value$/.test(lowerRaw)) {
      return manaValue;
    }
    if (/^(?:its|that card's|that creature's) power$/.test(lowerRaw)) {
      return readFinite((moved[0] as any)?.power ?? (moved[0] as any)?.card?.power);
    }
    if (/^(?:its|that card's|that creature's) toughness$/.test(lowerRaw)) {
      return readFinite((moved[0] as any)?.toughness ?? (moved[0] as any)?.card?.toughness);
    }
  }

  const extended = tryResolveExtendedQuantity(state, controllerId, raw, ctx, runtime as any);
  if (extended !== null) return extended;

  return null;
}
