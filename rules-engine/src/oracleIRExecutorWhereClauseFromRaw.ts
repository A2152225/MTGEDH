/**
 * Origin parent: oracleIRExecutorMainLoop.ts
 * Cluster moved: kind-x steps whose "where X is" clause stayed on the raw text.
 * Public entry: withWhereClauseFromRaw
 */

import type { OracleEffectStep } from './oracleIR';

/** Attach a parsed where-clause when the amount is X and the clause is only in the raw text. */
export function withWhereClauseFromRaw(step: OracleEffectStep): OracleEffectStep {
  const current = step as OracleEffectStep & { whereX?: { kind: string; raw: string }; amount?: { kind?: string } };
  if (current.whereX) return step;
  if (!current.amount || current.amount.kind !== 'x') return step;
  const match = String(step.raw || '').match(/\bwhere\s+x\s+is\s+(.+?)(?:\.|$)/i);
  const clause = String(match?.[1] || '').trim();
  if (!clause) return step;
  return { ...step, whereX: { kind: 'where', raw: clause } } as OracleEffectStep;
}
