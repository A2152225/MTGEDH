/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: "N damage to any target, M damage to another target, and K damage to a third target"
 *   (Cone of Flame, Serpentine Spike). The executor already splits those amounts across
 *   chosen targets; the parsed unknown amount is what the canary flags. Also lowers
 *   "If a creature dealt damage this way would die this turn, exile it instead" onto a
 *   leave-battlefield exile replacement for those damaged creatures.
 * Public: rewritePerTargetDamageAbilities
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function normalize(text: string): string {
  return String(text || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
}

function isPerTargetDamageRaw(raw: string): boolean {
  return /\d+ damage to [^.]*?\btarget\b[^.]*?,\s*(?:and\s+)?\d+ damage to\b/i.test(raw);
}

function firstDamageAmount(raw: string): number | null {
  const match = raw.match(/\bdeals?\s+(\d+)\s+damage to\b/i);
  const amount = Number(match?.[1]);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function isThisWayDieExileRider(step: OracleEffectStep): boolean {
  if (step.kind !== 'conditional') return false;
  const raw = normalize(String((step as { condition?: { raw?: string }; raw?: string }).condition?.raw || step.raw || '')).toLowerCase();
  if (!/a creature dealt damage this way would die this turn/.test(raw)) return false;
  const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
    ? (step as { steps: readonly OracleEffectStep[] }).steps
    : [];
  return inner.some((entry) => entry.kind === 'exile' && /exile it instead/i.test(String(entry.raw || '')));
}

function rewriteStep(step: OracleEffectStep): OracleEffectStep {
  if (step.kind === 'deal_damage') {
    const raw = normalize(String(step.raw || ''));
    const amountKind = String((step as { amount?: { kind?: string } }).amount?.kind || '');
    if (amountKind === 'unknown' && isPerTargetDamageRaw(raw)) {
      const amount = firstDamageAmount(raw);
      if (amount) {
        return {
          ...(step as object),
          amount: { kind: 'number', value: amount },
        } as OracleEffectStep;
      }
    }
  }
  if (step.kind === 'conditional') {
    const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
      ? ((step as { steps: readonly OracleEffectStep[] }).steps).map(rewriteStep)
      : [];
    const elseSteps = Array.isArray((step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps)
      ? ((step as { elseSteps: readonly OracleEffectStep[] }).elseSteps).map(rewriteStep)
      : undefined;
    return {
      ...(step as object),
      steps: inner,
      ...(elseSteps ? { elseSteps } : {}),
    } as unknown as OracleEffectStep;
  }
  return step;
}

export function rewritePerTargetDamageAbilities<T extends {
  readonly steps?: readonly OracleEffectStep[];
}>(
  abilities: readonly T[],
): T[] {
  let changed = false;
  const rewritten = abilities.map((ability) => {
    const steps = (ability.steps || []).map((step) => {
      if (isThisWayDieExileRider(step)) {
        return {
          kind: 'grant_leave_battlefield_replacement',
          target: { kind: 'raw', text: 'creatures dealt damage this way' },
          destination: 'exile',
          raw: String(step.raw || 'If a creature dealt damage this way would die this turn, exile it instead'),
        } as OracleEffectStep;
      }
      return rewriteStep(step);
    });
    if (steps.length === (ability.steps || []).length && steps.every((step, index) => step === (ability.steps || [])[index])) {
      return ability;
    }
    changed = true;
    return { ...ability, steps };
  });
  return changed ? rewritten : [...abilities];
}
