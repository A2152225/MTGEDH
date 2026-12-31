/**
 * "Create X ..., where X is that card's mana value. Put X +1/+1 counters on each of those Zombies."
 * The second sentence uses the X defined by the earlier sentence's "where X is" clause, but the parser
 * leaves that later step without a whereX. Carry the nearest earlier step's whereX forward in the executor
 * (the parser-side carry-over lives in a file another lane owns).
 * Public entry: carryPriorSentenceWhereX.
 */
import type { OracleEffectStep } from './oracleIR';

type WhereX = { kind: string; raw: string };
type StepWithWhereX = OracleEffectStep & { whereX?: WhereX; amount?: { kind?: string } };

function whereXOf(step: OracleEffectStep | undefined): WhereX | undefined {
  if (!step) return undefined;
  const current = step as StepWithWhereX;
  if (current.whereX && String(current.whereX.raw || '').trim()) return current.whereX;
  const match = String(step.raw || '').match(/\bwhere\s+x\s+is\s+(.+?)(?:\.|$)/i);
  const clause = String(match?.[1] || '').trim();
  return clause ? { kind: 'where', raw: clause } : undefined;
}

function usesUndefinedX(step: OracleEffectStep): boolean {
  const current = step as StepWithWhereX;
  if (current.whereX) return false;
  if (!current.amount || current.amount.kind !== 'x') return false;
  return !/\bwhere\s+x\s+is\b/i.test(String(step.raw || ''));
}

export function carryPriorSentenceWhereX(
  step: OracleEffectStep,
  steps: readonly OracleEffectStep[] | undefined,
  stepIndex: number,
): OracleEffectStep {
  if (!Array.isArray(steps) || !usesUndefinedX(step)) return step;
  // stepIndex is absolute (may include a base offset); locate this step inside the current list.
  let index = steps.indexOf(step);
  if (index < 0 && stepIndex >= 0 && stepIndex < steps.length && steps[stepIndex] === step) index = stepIndex;
  if (index < 0) index = steps.findIndex((candidate) => candidate === step || (candidate?.kind === step.kind && candidate?.raw === step.raw));
  if (index <= 0) return step;
  for (let i = index - 1; i >= 0; i -= 1) {
    const where = whereXOf(steps[i]);
    if (where) return { ...step, whereX: { kind: 'where', raw: where.raw } } as OracleEffectStep;
  }
  return step;
}
