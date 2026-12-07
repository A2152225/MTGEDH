// "Discard up to two cards": the player chooses how many, from none up to that number (an
// any-number discard capped at N). The parser keeps the number as the amount; the raw text
// carries "up to". Public entry: discardUpToLimit.

import type { OracleEffectStep } from './oracleIR';

const DISCARD_UP_TO = /\bdiscards?\s+up\s+to\b/i;

/** The cap N for an "up to N" discard, or null when the step is not one. */
export function discardUpToLimit(step: Extract<OracleEffectStep, { kind: 'discard' }>): number | null {
  const amount = step.amount as any;
  if (amount?.kind !== 'number') return null;
  if (!DISCARD_UP_TO.test(String(step.raw || ''))) return null;
  const value = Number(amount.value);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}
