/**
 * Origin: am17 cluster 9 (unknown_amount, prior-step "that many / that much"). "Sacrifice all creatures you
 * control, then create that many ...", "exile all creatures you control. Then create that many ...",
 * "Sacrifice any number of lands, then add that much {C}", "return all cards exiled with ~ ... and you lose
 * that much life": the amount is the number of objects the immediately preceding zone-moving step committed.
 * Reads the step ledger (the same committed subjects "this way" consumers use); does nothing when an
 * earlier reader already bound a reference amount, when the previous step did not move objects, or when
 * no subjects were recorded for it, so the caller's existing path and gap stay in charge.
 * Public: bindThatManyToPriorStepSubjects.
 */
import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';

const CONSUMER_KINDS = new Set([
  'gain_life', 'lose_life', 'draw', 'create_token', 'add_mana', 'mill', 'look_select_top', 'look_top', 'discard',
]);
const ZONE_PRODUCER_KINDS = new Set(['sacrifice', 'destroy', 'exile', 'move_zone', 'mill', 'discard']);
const BARE_ANAPHOR = /^that (?:many|much)(?: cards?)?$/;

export function bindThatManyToPriorStepSubjects(
  loop: Pick<MainLoopStepFamilyCtx, 'stepIndex' | 'stepLedger' | 'appliedStepKinds' | 'lastReferenceAmount' | 'currentCtx'>,
  step: OracleEffectStep,
): OracleEffectStep | undefined {
  if (!CONSUMER_KINDS.has(step.kind)) return;
  const amount = (step as { amount?: { kind?: string; raw?: string } }).amount;
  if (amount?.kind !== 'reference_amount') return;
  if (!BARE_ANAPHOR.test(String(amount.raw || '').toLowerCase().trim())) return;
  // A trigger amount or an earlier reader (counted sacrifice prompts, shuffles) already supplies "that many".
  if (Number.isFinite(Number(loop.lastReferenceAmount ?? NaN))) return;
  if (Number.isFinite(Number((loop.currentCtx as { referenceAmount?: unknown }).referenceAmount ?? NaN))) return;
  const previous = loop.stepIndex - 1;
  if (previous < 0) return;
  const previousKind = loop.appliedStepKinds.get(previous);
  if (!previousKind || !ZONE_PRODUCER_KINDS.has(previousKind)) return;
  const subjects = loop.stepLedger.get(previous);
  if (!subjects) return;
  const count = new Set(subjects.map((snap) => String(snap.objectId || snap.cardInstanceId || ''))).size;
  return { ...step, amount: { kind: 'number', value: count } } as OracleEffectStep;
}
