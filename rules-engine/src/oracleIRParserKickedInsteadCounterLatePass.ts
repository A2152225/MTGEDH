/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIRLatePasses.ts
 * Cluster: "Counter A. If this spell was kicked, instead counter B" folds into one
 *   conditional with the unkicked counter on elseSteps, so the kicked branch
 *   replaces the first counter instead of running both.
 * Public: rewriteKickedInsteadCounterAbilities
 * Leaf must not import oracleIR.ts or oracleIRParserParseOracleTextToIRLatePasses.ts.
 */

import type { OracleEffectStep } from './oracleIR-handlers/oracleIREffectStep';

function stepRaw(step: OracleEffectStep | undefined): string {
  return String((step as { raw?: unknown } | undefined)?.raw || '')
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function isKickedInsteadCounterConditional(step: OracleEffectStep | undefined): boolean {
  if (!step || step.kind !== 'conditional') return false;
  const conditionRaw = String((step as { condition?: { raw?: unknown } }).condition?.raw || '')
    .replace(/\u2019/g, "'")
    .trim()
    .toLowerCase();
  if (conditionRaw !== 'this spell was kicked') return false;
  if (!/\binstead\b/i.test(stepRaw(step))) return false;
  const inner = Array.isArray((step as { steps?: readonly OracleEffectStep[] }).steps)
    ? (step as { steps: readonly OracleEffectStep[] }).steps
    : [];
  return inner.length === 1 && inner[0]?.kind === 'counter_spell';
}

function foldKickedInsteadCounterSteps(steps: readonly OracleEffectStep[]): OracleEffectStep[] {
  const nextSteps = [...steps];
  for (let index = 0; index < nextSteps.length - 1; index += 1) {
    const current = nextSteps[index];
    const next = nextSteps[index + 1];
    if (current?.kind !== 'counter_spell' || !isKickedInsteadCounterConditional(next)) continue;
    const conditional = next as Extract<OracleEffectStep, { kind: 'conditional' }>;
    nextSteps.splice(index, 2, {
      ...conditional,
      elseSteps: [current],
    });
  }
  return nextSteps;
}

export function rewriteKickedInsteadCounterAbilities<T extends { steps?: readonly OracleEffectStep[]; type?: string; text?: string }>(
  abilities: readonly T[],
): T[] {
  const folded = abilities.map((ability) => {
    const steps = foldKickedInsteadCounterSteps(ability.steps || []);
    return steps === ability.steps || (
      steps.length === (ability.steps || []).length
      && steps.every((step, index) => step === (ability.steps || [])[index])
    )
      ? ability
      : { ...ability, steps };
  });

  const merged: T[] = [];
  for (let index = 0; index < folded.length; index += 1) {
    const current = folded[index];
    const next = folded[index + 1];
    const currentSteps = current.steps || [];
    const nextSteps = next?.steps || [];
    if (
      currentSteps.length === 1
      && currentSteps[0]?.kind === 'counter_spell'
      && nextSteps.length === 1
      && isKickedInsteadCounterConditional(nextSteps[0])
    ) {
      const conditional = nextSteps[0] as Extract<OracleEffectStep, { kind: 'conditional' }>;
      merged.push({
        ...next,
        type: next?.type || current.type,
        text: `${String(current.text || '').trim()} ${String(next?.text || '').trim()}`.trim(),
        steps: [{
          ...conditional,
          elseSteps: [currentSteps[0]],
        }],
      } as T);
      index += 1;
      continue;
    }
    merged.push(current);
  }
  return merged;
}
