/**
 * Token amount and replacement-spec resolution helpers.
 * Extracted from oracleIRExecutorTokenBattlefieldAdd.ts to keep that file under 40KB.
 * Public: resolveTokenAmount, resolveTokenCreationSpecsForReplacementEffects.
 */

import type { GameState, PlayerID, BattlefieldPermanent } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { evaluateModifyPtWhereX } from './oracleIRExecutorModifyPtWhereEvaluator';
import { findSourceObjectByIdAcrossState } from './oracleIRExecutorTokenCopySource';
import { getCardManaValue, quantityToNumber } from './oracleIRExecutorPlayerUtils';
import { tryResolveForEachReferenceAmount } from './oracleIRExecutorForEachQuantity';
import { collectThisWayDestroyedObjects, collectThisWayGraveyardObjects } from './oracleIRExecutorReferenceUtils';
import { resolveDestroyedThisWayAmount } from './oracleIRExecutorDestroyedThisWayAmount';
import { evaluateActedThisWayCount } from './oracleIRExecutorActedThisWayCounts';

export type TokenStepRuntime = {
  readonly lastMovedBattlefieldPermanentIds?: readonly string[];
  readonly lastMovedCards?: readonly any[];
  readonly lastMilledCards?: readonly any[];
  readonly lastReferenceAmount?: number;
  readonly lastSacrificedPermanents?: readonly any[];
  readonly lastCreatedTokenIds?: readonly string[];
};

export type TokenCreationSpec = {
  readonly tokenHint: string;
  readonly amount: number;
};

function normalizeTokenTypeText(value: unknown): string {
  return String(value || '')
    .replace(/\u2019/g, "'")
    .toLowerCase()
    .replace(/\b(?:token|tokens|artifact|creature|enchantment)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenHintMatchesReplacementType(tokenHint: string, tokenType: string): boolean {
  const normalizedHint = normalizeTokenTypeText(tokenHint);
  const normalizedType = normalizeTokenTypeText(tokenType);
  if (!normalizedHint || !normalizedType) return false;
  return normalizedHint === normalizedType || normalizedHint.includes(normalizedType);
}

function quantitySpecToNumber(value: unknown): number {
  if (!value || typeof value !== 'object') return 1;
  const kind = String((value as any).kind || '').trim();
  if (kind === 'number') {
    const n = Number((value as any).value);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 1;
  }
  if (kind === 'one') return 1;
  return 1;
}

function readFiniteAmount(value: unknown): number | null {
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.max(0, Math.floor(amount)) : null;
}

function parseSmallTokenQuantityText(value: string | undefined): number | null {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number.parseInt(raw, 10);
  const wordCounts: Record<string, number> = {
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
  };
  return wordCounts[raw] ?? null;
}

function pluralizeCountExpression(value: string): string {
  const raw = String(value || '')
    .replace(/\.$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return raw;
  if (/\b(?:you|they|player|opponent|control|controls|this way|this turn|attacking|blocked|died|destroyed)\b/i.test(raw)) {
    const words = raw.split(/\s+/g);
    const first = words[0] || '';
    // Head noun sits right before its first post-modifier: "basic land type among lands you control",
    // "white mana symbol in the mana costs of permanents you control", "creature card in your graveyard".
    const modifierIndex = words.findIndex((word, index) => index > 0 && /^(?:among|in|on|you|that|with|your|they|from|attached)$/i.test(word));
    const nounIndex = modifierIndex > 0
      ? modifierIndex - 1
      : (/^(?:non[- ]?token|non[- ]?land|tapped|untapped|attacking|blocked|other)$/i.test(first) && words[1] ? 1 : 0);
    const noun = words[nounIndex] || '';
    if (noun && !/(?:s|x|ch|sh)$/i.test(noun) && !/^(?:each|one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(noun)) {
      words[nounIndex] = `${noun}s`;
      return words.join(' ');
    }
  }
  return raw;
}

function evaluateTokenAmountExpression(
  state: GameState,
  controllerId: PlayerID,
  expression: string,
  ctx: OracleIRExecutionContext,
  runtime?: TokenStepRuntime,
  step?: OracleEffectStep,
): number | null {
  const rawExpression = String(expression || '')
    .replace(/\.$/g, '')
    .replace(/^the\s+difference$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rawExpression) return null;

  const counterOnItMatch = rawExpression.match(/^([a-z/+.-]+) counters? on it$/i);
  if (counterOnItMatch) {
    const counterName = String(counterOnItMatch[1] || '').trim();
    const evaluatedCounter = evaluateModifyPtWhereX(
      state,
      controllerId,
      `X is the number of ${counterName} counters on it`,
      String(ctx.sourceId || ctx.targetPermanentId || '').trim() || undefined,
      ctx,
      runtime as any,
      0,
      step,
    );
    if (evaluatedCounter !== null) return Math.max(0, Math.floor(evaluatedCounter));
  }

  const evaluated = evaluateModifyPtWhereX(
    state,
    controllerId,
    /^x\s+is\b/i.test(rawExpression) ? rawExpression : `X is ${rawExpression}`,
    undefined,
    ctx,
    runtime as any,
    0,
    step,
  );
  return evaluated === null ? null : Math.max(0, Math.floor(evaluated));
}

function resolveForEachPerTokenAmount(
  perTokenAmountRaw: string,
  ctx: OracleIRExecutionContext,
  runtime?: TokenStepRuntime,
): number | null {
  if (/^x$/i.test(perTokenAmountRaw)) {
    return readFiniteAmount(ctx.referenceAmount ?? runtime?.lastReferenceAmount);
  }
  if (/^twice\s+x$/i.test(perTokenAmountRaw)) {
    const ref = readFiniteAmount(ctx.referenceAmount ?? runtime?.lastReferenceAmount);
    return ref === null ? null : ref * 2;
  }
  return parseSmallTokenQuantityText(perTokenAmountRaw);
}

function isGraveyardThisWayCountExpression(countedExpression: string): boolean {
  return /\b(?:milled this way|put into (?:a |your |their |the )?graveyard this way)\b/i.test(
    String(countedExpression || ''),
  );
}

function resolveForEachTokenAmount(
  state: GameState,
  controllerId: PlayerID,
  raw: string,
  ctx: OracleIRExecutionContext,
  runtime?: TokenStepRuntime,
  step?: OracleEffectStep,
): number | null {
  const match = String(raw || '').match(
    /^for each\s+(.+?),\s+(?:(?:you|they|that player|target player|target opponent)\s+)?create(?:s)?\s+(twice\s+x|that many|that much|a|an|\d+|x|[a-z]+)\s+/i
  );
  if (!match) return null;

  const countedExpression = String(match[1] || '').trim();
  const perTokenAmountRaw = String(match[2] || '').trim();
  const perTokenAmount = resolveForEachPerTokenAmount(perTokenAmountRaw, ctx, runtime);

  if (isGraveyardThisWayCountExpression(countedExpression)) {
    const objects = collectThisWayGraveyardObjects(ctx, countedExpression, runtime, step);
    return objects.length * (perTokenAmount ?? 1);
  }

  if (/\bcountered this way\b/i.test(countedExpression)) {
    const moved = Array.isArray(runtime?.lastMovedCards) && runtime.lastMovedCards.length > 0
      ? runtime.lastMovedCards
      : (Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []);
    return moved.length * (perTokenAmount ?? 1);
  }

  if (/\bsacrificed this way\b/i.test(countedExpression)) {
    const sacrificed = Array.isArray(runtime?.lastSacrificedPermanents) ? runtime.lastSacrificedPermanents : [];
    if (sacrificed.length === 0) return null;
    const counted = sacrificed.filter((card: any) => {
      const typeLine = String(card?.type_line || card?.typeLine || card?.card?.type_line || '').toLowerCase();
      if (/\bartifacts?\b/i.test(countedExpression)) return typeLine.includes('artifact');
      if (/\bcreatures?\b/i.test(countedExpression)) return typeLine.includes('creature');
      if (/\blands?\b/i.test(countedExpression)) return typeLine.includes('land');
      return true;
    });
    return counted.length * (perTokenAmount ?? 1);
  }

  if (/\breturned this way\b/i.test(countedExpression) && /\bopponents?\b/i.test(countedExpression)) {
    const moved = [
      ...(Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : []),
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
    ];
    if (moved.length === 0) return null;
    const spellController = String(ctx.controllerId || '').trim();
    const opponents = new Set<string>();
    for (const card of moved) {
      const typeLine = String((card as any)?.type_line || (card as any)?.card?.type_line || '').toLowerCase();
      if (/\bcreatures?\b/i.test(countedExpression) && !typeLine.includes('creature')) continue;
      const who = String((card as any)?.controllerId ?? (card as any)?.controller ?? (card as any)?.card?.controller ?? '').trim();
      if (who && who !== spellController) opponents.add(who);
    }
    return opponents.size * (perTokenAmount ?? 1);
  }

  if (/\bexiled this way\b/i.test(countedExpression)) {
    const exiled = Array.isArray((ctx as { lastExiledCards?: readonly unknown[] }).lastExiledCards)
      ? (ctx as { lastExiledCards: readonly unknown[] }).lastExiledCards
      : [];
    if (exiled.length === 0) return null;
    const wantsCreature = /\bcreatures?\b/i.test(countedExpression);
    const sourceId = String(ctx.sourceId || '').trim();
    const seen = new Set<string>();
    const counted = exiled.filter((card: any) => {
      const id = String(card?.id || card?.card?.id || '').trim();
      if (id) {
        if (seen.has(id)) return false;
        seen.add(id);
      }
      const otherRaw = `${countedExpression} ${String(step?.raw || '')}`;
      if (sourceId && id === sourceId && /\bother\b/i.test(otherRaw)) return false;
      const typeLine = String(card?.type_line || card?.card?.type_line || '').toLowerCase();
      if (/\bartifact or land\b/i.test(countedExpression)) {
        return typeLine.includes('artifact') || typeLine.includes('land');
      }
      if (wantsCreature) return typeLine.includes('creature');
      return true;
    });
    return counted.length * (perTokenAmount ?? 1);
  }

  if (/\b(?:destroyed|died) this way\b/i.test(countedExpression)) {
    const expression = countedExpression
      .replace(/\bnontoken\b/gi, ' ')
      .replace(/\byou controlled\b/gi, ' ')
      .replace(/\bthat (?:was|were)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const objects = collectThisWayDestroyedObjects(ctx, expression, runtime, step);
    let counted = /\bnontoken\b/i.test(countedExpression)
      ? objects.filter((obj: any) => obj?.isToken !== true && obj?.card?.isToken !== true)
      : objects;
    if (/\byou controlled\b/i.test(countedExpression)) {
      const owner = String(ctx.controllerId || '').trim();
      counted = counted.filter((obj: any) =>
        String(obj?.controllerId ?? obj?.controller ?? obj?.card?.controller ?? '').trim() === owner);
    }
    return counted.length * (perTokenAmount ?? 1);
  }

  if (/^(?:of )?those creatures$/i.test(countedExpression)) {
    const ids = [
      ...(Array.isArray(ctx.selectorContext?.chosenObjectIds) ? ctx.selectorContext.chosenObjectIds : []),
      ...(Array.isArray(ctx.chosenObjectIds) ? ctx.chosenObjectIds : []),
      ...(Array.isArray((ctx as unknown as { targets?: readonly unknown[] }).targets)
        ? (ctx as unknown as { targets: readonly unknown[] }).targets
        : []),
    ].map((id) => String(id || '').trim()).filter(Boolean);
    const unique = [...new Set(ids)];
    if (unique.length === 0) return null;
    return unique.length * (perTokenAmount ?? 1);
  }

  if (/\btapped this way\b/i.test(countedExpression)) {
    const tapped = evaluateActedThisWayCount(String(controllerId), countedExpression, ctx, state);
    if (tapped !== null) return tapped * (perTokenAmount ?? 1);
  }

  if (/\bthis way\b/i.test(countedExpression)) {
    const fallbackAmount = readFiniteAmount(runtime?.lastReferenceAmount ?? ctx.referenceAmount);
    if (fallbackAmount !== null) return fallbackAmount;
  }

  const count = evaluateTokenAmountExpression(
    state,
    controllerId,
    `the number of ${pluralizeCountExpression(countedExpression)}`,
    ctx,
    runtime,
    step,
  );
  if (count === null) return null;

  return count * (perTokenAmount ?? 1);
}

function resolveEqualToTokenAmount(
  state: GameState,
  controllerId: PlayerID,
  raw: string,
  ctx: OracleIRExecutionContext,
  runtime?: TokenStepRuntime,
  step?: OracleEffectStep,
): number | null {
  const match = String(raw || '').match(/\bcreate(?:s)?\s+a\s+number\s+of\s+.+?\s+tokens?\s+equal\s+to\s+(.+)$/i);
  if (!match) return null;
  return evaluateTokenAmountExpression(state, controllerId, String(match[1] || ''), ctx, runtime, step);
}

export function resolveTokenCreationSpecsForReplacementEffects(
  state: GameState,
  playerId: PlayerID,
  tokenHint: string,
  amount: number
): readonly TokenCreationSpec[] {
  const effects = Array.isArray((state as any).tokenCreationReplacementEffects)
    ? (state as any).tokenCreationReplacementEffects
    : [];
  if (effects.length === 0) return [{ tokenHint, amount }];

  let specs: TokenCreationSpec[] = [{ tokenHint, amount }];
  for (const effect of effects) {
    const playerIds = Array.isArray(effect?.playerIds)
      ? effect.playerIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    if (playerIds.length > 0 && !playerIds.includes(String(playerId))) continue;

    const tokenTypes = Array.isArray(effect?.tokenTypes)
      ? effect.tokenTypes.map((value: unknown) => String(value || '').trim().toLowerCase()).filter(Boolean)
      : [];
    if (tokenTypes.length === 0) continue;

    const nextSpecs: TokenCreationSpec[] = [];
    for (const spec of specs) {
      const matches = tokenTypes.some(tokenType => tokenHintMatchesReplacementType(spec.tokenHint, tokenType));
      if (!matches) {
        nextSpecs.push(spec);
        continue;
      }

      if (effect.mode === 'replace_with_one_of_each') {
        for (const tokenType of tokenTypes) {
          nextSpecs.push({ tokenHint: tokenType, amount: spec.amount });
        }
        continue;
      }

      if (effect.mode === 'add_additional_token') {
        nextSpecs.push({
          tokenHint: spec.tokenHint,
          amount: spec.amount + quantitySpecToNumber(effect.additionalAmount),
        });
        continue;
      }

      nextSpecs.push(spec);
    }
    specs = nextSpecs;
  }

  return specs;
}


export function resolveTokenAmount(
  state: GameState,
  step: Extract<OracleEffectStep, { kind: 'create_token' }>,
  ctx: OracleIRExecutionContext,
  runtime?: TokenStepRuntime
): number | null {
  // A bound quantity already includes the per-object factor.
  if ('outcomeReference' in step && step.amount.kind === 'number') return step.amount.value;
  const rawText = String(step.raw || '').trim();
  if (/\bfor each\b/i.test(rawText) && /\bthis way\b/i.test(rawText)) {
    const controllerIdForEach = (String(ctx.controllerId || '').trim() || ctx.controllerId) as PlayerID;
    if (controllerIdForEach) {
      const suffix = /^for each\b/i.test(rawText) ? null : rawText.match(/\bfor each\s+(.+?)\.?$/i);
      const counted = suffix ? String(suffix[1] || '').trim() : '';
      const synthetic = counted ? `For each ${counted}, create a token` : rawText;
      const fromEach = resolveForEachTokenAmount(state, controllerIdForEach, synthetic, ctx, runtime, step);
      if (fromEach !== null) return fromEach;
    }
  }
  const numericAmount = quantityToNumber(step.amount, ctx);
  if (numericAmount !== null) return numericAmount;
  if ((step.amount as any)?.kind === 'votes_for_choice') {
    const choice = String((step.amount as any).choice || '').trim().toLowerCase();
    const counts = (ctx as any)?.voteChoiceCounts ?? (state as any)?.lastVoteResults ?? (state as any)?.councilVoteResults;
    if (counts && typeof counts === 'object') {
      for (const [k, v] of Object.entries(counts)) {
        if (k.trim().toLowerCase() === choice) return Math.max(0, Math.floor(Number(v) || 0));
      }
    }
    return 0;
  }
  if ((step.amount as any)?.kind === 'reference_amount') {
    const refRaw = String((step.amount as any).raw || '').trim().toLowerCase();
    if (refRaw === 'damage_prevented_this_way') {
      return Math.max(0, Math.floor(Number((ctx as any).damagePreventedThisWay ?? ctx.referenceAmount ?? runtime?.lastReferenceAmount ?? 0) || 0));
    }
    const scaledXMatch = rawText.toLowerCase().match(/\b(half|twice|three times)\s+x\b(?:[^.,;]*?,?\s*rounded\s+(up|down))?/i);
    if (scaledXMatch || refRaw === 'half') {
      const source = findSourceObjectByIdAcrossState(state, String(ctx.sourceId || '').trim());
      const rawX = (ctx as any)?.xValue ?? (source as any)?.xValue ?? (source as any)?.card?.xValue;
      const xVal = Number(rawX);
      if (Number.isFinite(xVal)) {
        const x = Math.max(0, Math.floor(xVal));
        const multWord = (scaledXMatch?.[1] || refRaw || '').toLowerCase();
        if (multWord === 'twice') return x * 2;
        if (multWord === 'three times') return x * 3;
        if (multWord === 'half') {
          const roundDir = (scaledXMatch?.[2] || (/\brounded\s+up\b/i.test(rawText) ? 'up' : 'down')).toLowerCase();
          return roundDir === 'up' ? Math.ceil(x / 2) : Math.floor(x / 2);
        }
      }
    }
    if (refRaw === 'that many' || refRaw === 'that much') {
      const n = Number(runtime?.lastReferenceAmount ?? (ctx as any).lastReferenceAmount ?? ctx.referenceAmount ?? (Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards.length : NaN));
      if (Number.isFinite(n)) return Math.max(0, Math.floor(n));
    }
  }
  if ((step.amount as any)?.kind === 'x') {
    const rawLower = String(step.raw || '').toLowerCase();
    if (/\bfor each nonland card revealed this way\b/.test(rawLower)) {
      const rev = Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : [];
      return rev.filter((c: any) => !/\bland\b/.test(String(c?.type_line || c?.card?.type_line || '').toLowerCase())).length;
    }
    const oppPoison = rawLower.match(/\bfor each opponent with (three|\d+) or more poison counters\b/);
    if (oppPoison) {
      const need = oppPoison[1] === 'three' ? 3 : Number(oppPoison[1]);
      return ((state.players || []) as any[]).filter((p) => {
        const pid = String(p?.id || '').trim();
        if (!pid || pid === String(ctx.controllerId || '').trim()) return false;
        const poison = Number(p?.poisonCounters ?? p?.counters?.poison ?? (state as any)?.poisonCounters?.[pid] ?? 0);
        return poison >= need;
      }).length;
    }
    const enteredTypes = rawLower.match(/where x is the number of ([a-z]+(?:\s+and\/or\s+[a-z]+)?) that entered the battlefield under your control this turn/);
    if (enteredTypes) {
      const wanted = enteredTypes[1]!.split(/\s+and\/or\s+/).map((w) => w.trim().replace(/s$/, ''));
      return ((state.battlefield || []) as any[]).filter((p) => {
        if (String(p?.controller || '').trim() !== String(ctx.controllerId || '').trim()) return false;
        if (p?.enteredThisTurn !== true) return false;
        const tokens = String(p?.card?.type_line || p?.type_line || '').toLowerCase().split(/[\s\u2014-]+/);
        return wanted.some((w) => tokens.includes(w));
      }).length;
    }
  }
  if (step.amount.kind === 'reference_amount') {
    const referenced = tryResolveForEachReferenceAmount(
      state,
      (String(ctx.controllerId || '').trim() || ctx.controllerId) as PlayerID,
      String(step.amount.raw || ''),
      ctx,
      { runtime: runtime as any },
    );
    if (referenced !== null) return referenced;
    const fromRuntime = readFiniteAmount(runtime?.lastReferenceAmount);
    if (fromRuntime !== null) return fromRuntime;
    const source = findSourceObjectByIdAcrossState(state, String(ctx.sourceId || '').trim());
    const squadTimesPaid = Number(
      (source as any)?.squadTimesPaid
      ?? (source as any)?.card?.squadTimesPaid
      ?? (ctx as any)?.sourceCard?.squadTimesPaid,
    );
    if (Number.isFinite(squadTimesPaid)) return Math.max(0, Math.floor(squadTimesPaid));
    if (/copy of it/i.test(String(step.token || '')) || /\bsquad\b/i.test(String(step.raw || ''))) {
      return 0;
    }
    return null;
  }
  if (step.amount.kind !== 'x') return null;

  const controllerId = (String(ctx.controllerId || '').trim() || ctx.controllerId) as PlayerID;
  if (!controllerId) return null;

  const raw = String(step.raw || '').trim();
  const twiceXMultiplier = /\bcreate(?:s)?\s+twice\s+x\b/i.test(raw) ? 2 : 1;

  // "For each X, create ..." is a leading count, handled below. A suffix
  // "create ... token for each X" is the only form this match should own.
  // Treating the leading form as a suffix fed the create clause into a
  // battlefield count and produced 0 tokens.
  const suffixForEachMatch = /^for each\b/i.test(raw)
    ? null
    : raw.match(/\bfor each\s+(.+?)\.?$/i);
  if (suffixForEachMatch) {
    const countedExpression = String(suffixForEachMatch[1] || '').trim();
    const count =
      evaluateTokenAmountExpression(state, controllerId, countedExpression, ctx, runtime, step) ??
      evaluateTokenAmountExpression(
        state,
        controllerId,
        `the number of ${pluralizeCountExpression(countedExpression)}`,
        ctx,
        runtime,
        step,
      );
    if (count !== null) return count;
  }

  const forEachAmount = resolveForEachTokenAmount(state, controllerId, raw, ctx, runtime, step);
  if (forEachAmount !== null) return forEachAmount;

  const forEachSubtype = raw.toLowerCase().match(/\bfor each ([a-z][a-z-]{1,24}) you control\b/);
  if (forEachSubtype) {
    const sub = forEachSubtype[1]!.trim().replace(/s$/, '');
    if (sub && sub !== 'permanent' && sub !== 'card' && sub !== 'spell') {
      return ((state.battlefield || []) as any[]).filter((p) => {
        if (String(p?.controller || '').trim() !== String(controllerId || '').trim()) return false;
        const tl = String(p?.card?.type_line || p?.type_line || '').toLowerCase();
        return tl.split(/[\s\u2014-]+/).includes(sub);
      }).length;
    }
  }

  const equalToAmount = resolveEqualToTokenAmount(state, controllerId, raw, ctx, runtime, step);
  if (equalToAmount !== null) return equalToAmount * twiceXMultiplier;

  const whereMatch = raw.match(/\bwhere\s+x\s+is\s+(.+)$/i);
  if (!whereMatch) {
    // A plain "Create X ..." on a spell or ability whose X was chosen at cast/activation (Martial Coup,
    // Hordeling Outburst-style X makers) reads that announced X. Without this the amount stayed unknown
    // and the whole step was skipped.
    const announcedX = readFiniteAmount(ctx.xValue);
    if (announcedX !== null) return Math.max(0, Math.floor(announcedX)) * twiceXMultiplier;
    const contextX = readFiniteAmount(ctx.referenceAmount ?? runtime?.lastReferenceAmount);
    return contextX === null ? null : contextX * twiceXMultiplier;
  }

  const whereExpr = String(whereMatch[1] || '')
    .replace(/\s+with\s+["'][\s\S]*$/i, '')
    .trim()
    .replace(/["')\].]+$/g, '')
    .replace(/[.;:,]+$/g, '')
    .trim();
  // "where X is twice the number of cards exiled this way" with nothing exiled by the effect itself (Corpseweft): the cards
  // were exiled to pay the cost, and the activation fixed X then (CR 601.2h / 602.2b), so it rides on the ability as xValue.
  if (/\bexiled this way\b/i.test(whereExpr) && !/\bexile\b/i.test(raw.slice(0, whereMatch.index || 0))) {
    const costX = readFiniteAmount(ctx.xValue);
    if (costX !== null) return Math.max(0, Math.floor(costX)) * twiceXMultiplier;
  }
  const destroyedThisWay = resolveDestroyedThisWayAmount(whereExpr, ctx, runtime, step);
  if (destroyedThisWay !== null) return destroyedThisWay * twiceXMultiplier;
  const whereRaw = `X is ${whereExpr}`;
  const targetCreatureId = String(
    ctx.targetCreatureId ||
      ctx.targetPermanentId ||
      ctx.selectorContext?.targetCreatureId ||
      ctx.selectorContext?.targetPermanentId ||
      ''
  ).trim() || undefined;
  const evaluated = evaluateModifyPtWhereX(
    state,
    controllerId,
    whereRaw,
    targetCreatureId,
    ctx,
    runtime as any,
    0,
    step,
  );
  if (evaluated !== null) return evaluated * twiceXMultiplier;

  const normalizedWhere = String(whereRaw || '').trim().toLowerCase();
  if (/^x is that (?:creature|artifact|enchantment|permanent)'s mana value$/.test(normalizedWhere)) {
    const creature = targetCreatureId
      ? (state.battlefield || []).find((perm) => String((perm as any)?.id || '').trim() === targetCreatureId)
      : undefined;
    const moved = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : []),
      ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
    ];
    const destroyed = [
      ...(Array.isArray((runtime as any)?.lastDestroyedPermanents) ? (runtime as any).lastDestroyedPermanents : []),
      ...(Array.isArray((ctx as any).lastDestroyedPermanents) ? (ctx as any).lastDestroyedPermanents : []),
    ];
    const snapshot = creature || moved[moved.length - 1] || destroyed[destroyed.length - 1];
    const creatureManaValue = snapshot ? getCardManaValue(snapshot) : null;
    if (creatureManaValue !== null) return creatureManaValue * twiceXMultiplier;
    const boundCmc = Number((ctx as any)?.referenceSpellManaValue ?? ctx.xValue);
    if (Number.isFinite(boundCmc) && boundCmc > 0) return Math.floor(boundCmc) * twiceXMultiplier;
  }

  if (/^x is the number of unlocked doors among rooms you control$/.test(normalizedWhere)) {
    return (
      (state.battlefield || []).reduce((sum: number, perm: any) => {
        if (String(perm?.controller || '').trim() !== String(controllerId || '').trim()) return sum;
        return sum + (Array.isArray(perm?.unlockedDoors) ? perm.unlockedDoors.length : 0);
      }, 0) * twiceXMultiplier
    );
  }

  const sacrificed = Array.isArray(runtime?.lastSacrificedPermanents)
    ? runtime.lastSacrificedPermanents
    : Array.isArray((ctx as any).lastSacrificedPermanents)
      ? (ctx as any).lastSacrificedPermanents
      : [];
  if (sacrificed.length > 0) {
    const snapshot = sacrificed[sacrificed.length - 1] as any;
    const readFiniteStat = (value: unknown): number | null => {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    };
    if (
      /^x is that creature's toughness$/.test(normalizedWhere) ||
      /^x is the sacrificed creature's toughness$/.test(normalizedWhere)
    ) {
      const toughness = readFiniteStat(
        snapshot?.toughness ?? snapshot?.effectiveToughness ?? snapshot?.card?.toughness,
      );
      if (toughness !== null) return toughness * twiceXMultiplier;
    }
    if (
      /^x is that creature's power$/.test(normalizedWhere) ||
      /^x is the sacrificed creature's power$/.test(normalizedWhere)
    ) {
      const power = readFiniteStat(snapshot?.power ?? snapshot?.effectivePower ?? snapshot?.card?.power);
      if (power !== null) return power * twiceXMultiplier;
    }
  }

  const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
  if (moved.length !== 1) return null;

  const normalized = normalizedWhere;
  const movedCard = moved[0] as any;
  const readFinite = (value: unknown): number | null => {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };

  if (/^x is (?:its|that card's|that creature's|the exiled card's|the exiled creature's) power$/.test(normalized)) {
    return readFinite(movedCard?.power ?? movedCard?.card?.power);
  }
  if (/^x is (?:its|that card's|that creature's|the exiled card's|the exiled creature's) toughness$/.test(normalized)) {
    return readFinite(movedCard?.toughness ?? movedCard?.card?.toughness);
  }
  if (/^x is (?:its|that card's|that creature's|the exiled card's|the exiled creature's) mana value$/.test(normalized)) {
    const manaValue = getCardManaValue(movedCard);
    return manaValue === null ? null : manaValue;
  }

  return null;
}

