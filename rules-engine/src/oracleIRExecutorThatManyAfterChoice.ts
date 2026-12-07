// "Discard up to two cards, then draw that many cards." The discard is a player choice the
// server prompts for; "that many" is the number of cards actually discarded. If the follow-up
// runs before the choice is answered, the count is unknown and the draw is lost. Hold the
// follow-up and the rest of the ability as a continuation; the server resumes it after the
// answer and passes the count as the reference amount (oracleIrReferenceAmount).
// Public entry: isThatManyFollowupOfDeferredChoice.

import type { OracleEffectStep } from './oracleIR';

const COUNTING_CHOICE_STEP_KINDS: ReadonlySet<string> = new Set(['discard', 'sacrifice', 'exile', 'move_zone']);

function readsThatMany(step: OracleEffectStep): boolean {
  const amount = (step as any)?.amount;
  if (amount?.kind !== 'reference_amount') return false;
  return /^that\s+(?:many|much)$/i.test(String(amount.raw || '').trim());
}

export function isThatManyFollowupOfDeferredChoice(
  step: OracleEffectStep,
  lastStepOutcome: { readonly kind: string; readonly stepKind: string } | null,
): boolean {
  if (!lastStepOutcome || lastStepOutcome.kind !== 'choice_required') return false;
  if (!COUNTING_CHOICE_STEP_KINDS.has(String(lastStepOutcome.stepKind || ''))) return false;
  return readsThatMany(step);
}
