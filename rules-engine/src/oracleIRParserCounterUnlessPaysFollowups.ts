/**
 * Follow-up clauses of "Counter ... unless its controller pays ..." that depend on the payment.
 *   "If they do, ..."      -> paidSteps (the pay branch)
 *   "If they don't, ..."   -> appended to the nested steps (the decline branch)
 * "If that spell is countered this way, ..." stays a conditional: the executor checks that the
 * spell really was countered, and replacement forms ("exile it instead") are read from it.
 *
 * Public: dropRedundantIncubateSubject, foldCounterUnlessPaysFollowups.
 */
import type { OracleEffectStep, OracleIRAbility } from './oracleIR';

const PAID_RE = /^(?:they do|they pay|that player does|that player pays|its controller does|its controller pays|the player does)$/;
const DECLINED_RE = /^(?:they (?:don't|do not)(?: pay)?|that player (?:doesn't|does not)(?: pay)?|its controller (?:doesn't|does not)(?: pay)?|the player (?:doesn't|does not)(?: pay)?)$/;

/** "If they do, you incubate 2": the imperative form is the one the keyword-action parser reads. */
export function dropRedundantIncubateSubject(text: string): string {
  return String(text || '').replace(/(\bif [^.,\n]+,\s+)you\s+(?=incubate\s+(?:\d+|x)\b)/gi, '$1');
}

function conditionOf(step: any): string {
  if (step?.kind !== 'conditional' || step.condition?.kind !== 'if') return '';
  if (Array.isArray(step.elseSteps) && step.elseSteps.length > 0) return '';
  return String(step.condition.raw || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

function executable(steps: any): steps is OracleEffectStep[] {
  return Array.isArray(steps) && steps.length > 0
    && steps.every((step) => step && step.kind !== 'unknown' && step.kind !== 'grant_static_ability');
}

function isCounterUnlessPays(step: any): boolean {
  return step?.kind === 'unless_pays_mana' && !step.forEachOpponentStackObjects && !step.forEachPermanentText
    && !(Array.isArray(step.manaOptions) && step.manaOptions.length > 1)
    && Array.isArray(step.steps) && step.steps.some((inner: any) => inner?.kind === 'counter_spell');
}

export function foldCounterUnlessPaysFollowups(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => {
    const steps = (ability.steps || []) as any[];
    if (steps.length < 2) return ability;
    let changed = false;
    const next: any[] = [];
    for (let index = 0; index < steps.length; index += 1) {
      let step = steps[index];
      if (isCounterUnlessPays(step)) {
        for (;;) {
          const follow = steps[index + 1];
          const condition = conditionOf(follow);
          if (!condition || !executable(follow.steps)) break;
          if (PAID_RE.test(condition)) step = { ...step, paidSteps: [...(step.paidSteps || []), ...follow.steps] };
          else if (DECLINED_RE.test(condition)) step = { ...step, steps: [...step.steps, ...follow.steps] };
          else break;
          index += 1;
          changed = true;
        }
      }
      next.push(step);
    }
    return changed ? { ...ability, steps: next } : ability;
  });
}
