/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: "Target opponent [whose turn it is] may cast a spell from their hand
 *   without paying its mana cost. If they do, you copy that spell. …
 *   If they don't, you draw a card." (Cmdr. Troi family).
 * Public: rewriteOpponentMayCastFromHandCopyOrDrawSteps
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalizeClause(raw: unknown): string {
  return String(raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const MAY_CAST_FROM_HAND =
  /^target opponent(?: whose turn it is)? may cast a spell from their hand without paying its mana cost\.?$/i;

const THEY_DO_COPY =
  /^they do$/i;

const THEY_DONT =
  /^they don'?t$/i;

function isMayCastGrant(step: OracleEffectStep): boolean {
  if (step.kind !== 'grant_static_ability' && step.kind !== 'unknown') return false;
  return MAY_CAST_FROM_HAND.test(normalizeClause(step.raw));
}

function isTheyDoCopyConditional(step: OracleEffectStep): boolean {
  if (step.kind !== 'conditional') return false;
  const cond = normalizeClause((step as { condition?: { raw?: string } }).condition?.raw);
  if (!THEY_DO_COPY.test(cond)) return false;
  const nested = (step as { steps?: readonly OracleEffectStep[] }).steps || [];
  return nested.some((inner) => inner.kind === 'copy_spell');
}

function isTheyDontDrawConditional(step: OracleEffectStep): boolean {
  if (step.kind !== 'conditional') return false;
  const cond = normalizeClause((step as { condition?: { raw?: string } }).condition?.raw);
  if (!THEY_DONT.test(cond)) return false;
  const nested = (step as { steps?: readonly OracleEffectStep[] }).steps || [];
  return nested.some((inner) => inner.kind === 'draw');
}

function extractAllowNewTargets(steps: readonly OracleEffectStep[]): boolean {
  for (const step of steps) {
    if (step.kind === 'conditional') {
      const nested = (step as { steps?: readonly OracleEffectStep[] }).steps || [];
      if (extractAllowNewTargets(nested)) return true;
      continue;
    }
    if (step.kind === 'copy_spell' && (step as { allowNewTargets?: boolean }).allowNewTargets === true) {
      return true;
    }
  }
  return false;
}

function extractDrawAmount(steps: readonly OracleEffectStep[]): number {
  for (const step of steps) {
    if (step.kind === 'conditional') {
      const nested = (step as { steps?: readonly OracleEffectStep[] }).steps || [];
      const nestedAmount = extractDrawAmount(nested);
      if (nestedAmount > 0) return nestedAmount;
      continue;
    }
    if (step.kind === 'draw') {
      const amount = (step as { amount?: { kind?: string; value?: number } }).amount;
      if (amount?.kind === 'number' && Number.isFinite(amount.value)) {
        return Math.max(1, Math.floor(Number(amount.value)));
      }
      return 1;
    }
  }
  return 1;
}

function whoseTurnItIs(raw: string): boolean {
  return /\bwhose turn it is\b/i.test(raw);
}

/**
 * Collapse misparsed grant_static + If they do copy / If they don't draw into one
 * interactive choice step the server bridges to a hand free-cast prompt.
 */
export function rewriteOpponentMayCastFromHandCopyOrDrawSteps(
  steps: readonly OracleEffectStep[],
): readonly OracleEffectStep[] {
  if (!Array.isArray(steps) || steps.length < 2) return steps;

  const mayCastIndex = steps.findIndex(isMayCastGrant);
  if (mayCastIndex < 0) return steps;

  const rest = steps.slice(mayCastIndex + 1);
  const hasTheyDo = rest.some(isTheyDoCopyConditional);
  const hasTheyDont = rest.some(isTheyDontDrawConditional);
  if (!hasTheyDo || !hasTheyDont) return steps;

  const mayCast = steps[mayCastIndex]!;
  const mayCastRaw = String(mayCast.raw || '');
  const joinedRaw = [
    mayCastRaw,
    ...rest.filter((step) => isTheyDoCopyConditional(step) || isTheyDontDrawConditional(step)).map((step) => String(step.raw || '')),
  ].filter(Boolean).join(' ');

  const replacement: OracleEffectStep = {
    kind: 'opponent_may_cast_from_hand_copy_or_draw',
    who: { kind: 'target_opponent' },
    ...(whoseTurnItIs(mayCastRaw) ? { whoseTurnItIs: true } : {}),
    withoutPayingManaCost: true,
    allowNewTargets: extractAllowNewTargets(rest) || true,
    drawIfDeclined: { kind: 'number', value: extractDrawAmount(rest) },
    optional: true,
    raw: joinedRaw || mayCastRaw,
  } as OracleEffectStep;

  const keptBefore = steps.slice(0, mayCastIndex);
  const keptAfter = rest.filter(
    (step) => !isTheyDoCopyConditional(step) && !isTheyDontDrawConditional(step),
  );
  return [...keptBefore, replacement, ...keptAfter];
}
