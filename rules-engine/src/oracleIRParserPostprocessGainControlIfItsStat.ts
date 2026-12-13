/**
 * "Gain control of target creature if its toughness is 2 or less." (Welcome to the Fold, Rubinia-style riders)
 *
 * The gain-control clause parser keeps the trailing "if its <power|toughness|mana value> is ..." inside the
 * selector text, so the executor took control of any target. The trailing clause is a resolution-time check on the
 * same object (like oracleIRParserTargetActionIfItsStat.ts does for destroy), so the step becomes a conditional
 * whose condition the its-stat evaluator answers (numbers, number words and X).
 *
 * Origin parent: oracleIRParserPostprocessInsteadReplacementSteps.ts (runs before the "instead" fold so both the base
 * clause and its alternative carry their own check).
 * Public entry: splitGainControlIfItsStatAbilities
 */
import type { OracleEffectStep, OracleIRAbility } from './oracleIR';

const WHAT_IF_ITS_STAT =
  /^(.+?)\s+if\s+((?:its|that creature's|that permanent's)\s+(?:power|toughness|mana value)\s+is\s+.+?)\.?$/i;

function splitStep(step: OracleEffectStep): OracleEffectStep {
  const anyStep = step as any;
  if (anyStep?.kind === 'conditional') {
    const steps = Array.isArray(anyStep.steps) ? anyStep.steps.map(splitStep) : anyStep.steps;
    const elseSteps = Array.isArray(anyStep.elseSteps) ? anyStep.elseSteps.map(splitStep) : anyStep.elseSteps;
    return { ...anyStep, steps, ...(elseSteps ? { elseSteps } : {}) } as OracleEffectStep;
  }
  if (anyStep?.kind !== 'gain_control' || anyStep?.what?.kind !== 'raw') return step;
  const text = String(anyStep.what.text || '').replace(/\u2019/g, "'").trim();
  const match = text.match(WHAT_IF_ITS_STAT);
  if (!match || /\buntil\b|\bfor as long as\b/i.test(match[1]!)) return step;
  return {
    kind: 'conditional',
    condition: { kind: 'if', raw: match[2]!.trim() },
    steps: [{ ...anyStep, what: { ...anyStep.what, text: match[1]!.trim() } }],
    raw: anyStep.raw,
  } as OracleEffectStep;
}

export function splitGainControlIfItsStatAbilities(abilities: readonly OracleIRAbility[]): OracleIRAbility[] {
  return abilities.map((ability) => {
    const steps = ability.steps || [];
    const next = steps.map(splitStep);
    return next.some((step, index) => step !== steps[index]) ? { ...ability, steps: next } : ability;
  });
}
