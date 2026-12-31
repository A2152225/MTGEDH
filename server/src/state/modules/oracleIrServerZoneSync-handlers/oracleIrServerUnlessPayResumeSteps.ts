// Steps an unless-pay prompt resumes later. The resume only knows the one object being paid for, so:
//  - "For each spell and ability your opponents control, counter it unless ..." becomes one
//    single-object iteration per remaining stack object, starting with the one now asked about.
//  - A later instruction with its own announced permanent target keeps that target.
// Public: buildUnlessPayResumeSteps.
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import type { OracleIRExecutionContext, OracleIRExecutionResult } from '../../../../../rules-engine/src/oracleIRExecutor.js';
import { resolveUnlessPaysForEachStackObjectIds } from '../../../../../rules-engine/src/oracleIRExecutorUnlessPaysForEachPermanents.js';

function idOf(value: any): string {
  return String((value && typeof value === 'object' ? value.id ?? value.targetId : value) || '').trim();
}

function announcedPermanentTargets(state: any, ctx: any, item: any): string[] {
  const board = new Set(((state?.battlefield || []) as any[]).map((perm) => idOf(perm?.id)));
  const sel = ctx?.selectorContext || {};
  const fromItem = (Array.isArray(item?.targets) ? item.targets : []).map(idOf).filter((id: string) => board.has(id));
  if (fromItem.length) return [...new Set<string>(fromItem)];
  const raw = [ctx?.targetPermanentId, ctx?.targetCreatureId, sel.targetPermanentId, sel.targetCreatureId, ...(sel.chosenObjectIds || [])];
  return [...new Set<string>(raw.map(idOf).filter((id) => board.has(id)))];
}

export function buildUnlessPayResumeSteps(
  state: any,
  skipped: any,
  result: OracleIRExecutionResult,
  params: { irCtx: OracleIRExecutionContext; triggerItem?: any },
  boundSpellId: string,
): OracleEffectStep[] {
  let followups: any[] = (Array.isArray(result.pendingContinuationSteps) ? result.pendingContinuationSteps : []).filter((s) => s !== skipped);
  const stackIds = resolveUnlessPaysForEachStackObjectIds(state, skipped, params.irCtx);
  if (stackIds && stackIds.includes(boundSpellId)) {
    const { forEachOpponentStackObjects, ...single } = skipped;
    const inner = (id: string) => (skipped.steps || []).map((s: any) => (s.kind === 'counter_spell' ? { ...s, onlyStackId: id } : s));
    const order = [boundSpellId, ...stackIds.filter((id) => id !== boundSpellId)];
    return [...order.map((id) => ({ ...single, steps: inner(id), carriedStackId: id })), ...followups];
  }
  const targetsSpell = Boolean(boundSpellId) && /\btarget\b[^,]*\b(?:spell|ability)\b/i.test(String(skipped.raw || ''));
  if (targetsSpell) {
    const targeted = followups.filter((s) => !s.carriedTarget && /^(?:up to one )?target\b/i.test(String((s.target || s.what)?.text || ''))
      && !/\b(?:spell|ability|player|opponent)\b/i.test(String((s.target || s.what)?.text || '')));
    const ids = announcedPermanentTargets(state, params.irCtx, params.triggerItem);
    if (targeted.length === 1 && ids.length <= 1) {
      const optional = /^up to one\b/i.test(String((targeted[0].target || targeted[0].what).text));
      if (ids[0] || optional) followups = followups.map((s) => (s === targeted[0] ? { ...s, carriedTarget: { id: ids[0] || '' } } : s));
    }
  }
  return [skipped, ...followups];
}
