/**
 * Conditional spell damage references:
 * - "... target .... If this spell was kicked, it deals N damage to another target [creature]."
 * - "... deals N damage to any target. If <condition>, instead it deals M damage to that permanent
 *    or player and the damage can't be prevented."
 */
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

type AnyStep = any;

let unpreventableDepth = 0;
export function isCurrentDamageUnpreventable(): boolean {
  return unpreventableDepth > 0;
}

const textOf = (selector: any): string =>
  selector?.kind === 'raw' ? String(selector.text || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase() : '';

const UNPREVENTABLE_SUFFIX = /\s+and the damage can(?:'t|not) be prevented\.?$/i;
const BACK_REF = /^(?:that (?:permanent or player|player or permanent|permanent|creature|planeswalker|player|creature or planeswalker)|it)$/i;
const ANOTHER = /^another target(?: (creature|planeswalker|creature or planeswalker))?$/i;

export function prepareConditionalSpellDamage(
  steps: readonly OracleEffectStep[],
  targets: readonly unknown[] | undefined,
): OracleEffectStep[] {
  const ids = (targets || []).map((t: any) => typeof t === 'string' ? t : String(t?.id || t?.targetId || t?.permanentId || '')).filter(Boolean);
  const original = [...steps] as AnyStep[];
  let changed = false;

  const replacement = (base: AnyStep, alt: AnyStep, conditionalRaw: string): AnyStep | null => {
    if (base?.kind !== 'deal_damage' || alt?.kind !== 'deal_damage') return null;
    if (!/\binstead\b/i.test(conditionalRaw)) return null;
    const altText = textOf(alt.target);
    if (!UNPREVENTABLE_SUFFIX.test(altText) && altText !== 'that permanent or player' && altText !== 'that player or permanent') return null;
    const recipient = altText.replace(UNPREVENTABLE_SUFFIX, '').trim();
    if (!BACK_REF.test(recipient) && recipient !== textOf(base.target)) return null;
    if (base.division || alt.division || base.optional || alt.optional) return null;
    const source = textOf(alt.source);
    if (source && source !== textOf(base.source) && !/^(?:it|this permanent|this spell)$/.test(source)) return null;
    return {
      ...alt,
      target: base.target,
      source: base.source ?? alt.source,
      ...(UNPREVENTABLE_SUFFIX.test(altText) ? { damageCantBePrevented: true } : {}),
    };
  };

  const out: AnyStep[] = [];
  for (let i = 0; i < original.length; i++) {
    const step = original[i];
    const next = original[i + 1];

    if (step?.kind !== 'conditional' && next?.kind === 'conditional' && !next.elseSteps
        && Array.isArray(next.steps) && next.steps.length === 1
        && next.condition?.kind === 'if'
        && /^(?:this spell|it) was kicked$/i.test(String(next.condition.raw || '').trim())) {
      const rep = replacement(step, next.steps[0], String(next.raw || ''));
      if (rep) {
        out.push({ ...next, steps: [rep], elseSteps: [step] });
        changed = true;
        i++;
        continue;
      }
    }

    if (step?.kind === 'conditional' && Array.isArray(step.steps) && step.steps.length === 1
        && Array.isArray(step.elseSteps) && step.elseSteps.length === 1) {
      const rep = replacement(step.elseSteps[0], step.steps[0], String(step.raw || ''));
      if (rep) {
        out.push({ ...step, steps: [rep] });
        changed = true;
        continue;
      }
    }
    out.push(step);
  }

  // Two single targets: the first instance of "target" and a later conditional "another target".
  for (let i = 1; i < out.length; i++) {
    const cond = out[i];
    const prev = out[i - 1];
    if (cond?.kind !== 'conditional' || cond.elseSteps || !Array.isArray(cond.steps) || cond.steps.length !== 1) continue;
    const alt = cond.steps[0];
    if (alt?.kind !== 'deal_damage') continue;
    const match = ANOTHER.exec(textOf(alt.target));
    if (!match) continue;
    const prevRaw = String(prev?.raw || '');
    if (/\b(?:two|three|four|five|x|any number of)\s+(?:other\s+)?targets?\b|\bup to\b[^.]{0,20}\btargets?\b|\btargets\b/i.test(prevRaw)) continue;
    if ((prevRaw.match(/\btargets?\b/gi) || []).length !== 1) continue;
    const earlier = out.slice(0, i).map((s) => String(s?.raw || '')).join(' ');
    if ((earlier.match(/\btargets?\b/gi) || []).length !== 1) continue;
    if (ids.length !== 2) continue;
    const source = textOf(alt.source);
    out[i] = {
      ...cond,
      steps: [{
        ...alt,
        source: source === 'it' ? { kind: 'raw', text: 'this spell' } : alt.source,
        boundDistinctDamageTarget: { id: ids[1], previousId: ids[0], restriction: String(match[1] || '').toLowerCase() },
      }],
    };
    changed = true;
  }
  return changed ? out as OracleEffectStep[] : steps as OracleEffectStep[];
}

type DamageStep = Extract<OracleEffectStep, { kind: 'deal_damage' }>;
export function tryApplyPreparedDamageStep<R extends { readonly applied: boolean }>(
  state: any,
  step: DamageStep,
  ctx: OracleIRExecutionContext,
  apply: (state: any, step: DamageStep, ctx: OracleIRExecutionContext) => R,
): R | null {
  const s = step as any;
  const bound = s.boundDistinctDamageTarget as { id: string; previousId: string; restriction: string } | undefined;
  const unpreventable = s.damageCantBePrevented === true;
  if (!bound && !unpreventable) return null;

  const { boundDistinctDamageTarget: _bound, damageCantBePrevented: _flag, ...rest } = s;
  let nextStep: any = rest;
  let nextCtx: any = ctx;
  if (bound) {
    if (bound.id === bound.previousId) {
      return { applied: false, message: 'Skipped deal damage (duplicate distinct target): ' + step.raw, reason: 'unsupported_target' } as unknown as R;
    }
    const isPlayer = (state.players || []).some((p: any) => String(p?.id) === bound.id);
    const permanent = (state.battlefield || []).find((p: any) => String(p?.id) === bound.id);
    if (!isPlayer && !permanent) {
      return { applied: true, state, log: ['No damage dealt; target is gone: ' + step.raw], count: 0, excessDamageDealtThisWay: 0 } as unknown as R;
    }
    nextStep = { ...rest, target: { kind: 'raw', text: 'any target' } };
    nextCtx = {
      ...ctx,
      targetPlayerId: isPlayer ? bound.id : undefined,
      targetOpponentId: undefined,
      targetPermanentId: isPlayer ? undefined : bound.id,
      targetCreatureId: undefined,
      targetIds: [bound.id],
      targets: [bound.id],
      currentStepRaw: undefined,
      __looseBoundDamageApplied: true,
      selectorContext: {
        ...(ctx.selectorContext || {}),
        chosenObjectIds: [bound.id],
        targetPlayerId: isPlayer ? bound.id : undefined,
        targetOpponentId: undefined,
        targetPermanentId: isPlayer ? undefined : bound.id,
        targetCreatureId: undefined,
      },
    };
  }
  if (!unpreventable) return apply(state, nextStep, nextCtx);
  unpreventableDepth++;
  try {
    return apply(state, nextStep, nextCtx);
  } finally {
    unpreventableDepth--;
  }
}
