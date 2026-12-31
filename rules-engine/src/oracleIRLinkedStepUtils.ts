// Helpers shared by the linked follow-up preparations that run from prepareOutcomeStep.
// Public: recordLoopPosition, currentLoopOffset, followingSteps, noopStep, bindSinglePermanent,
// getScratch, setScratch, cleanText.
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';

const bases = new WeakMap<object, number>();
const scratch = new WeakMap<object, Record<string, any>>();

/** loop.stepIndex is absolute (resumed loops start later), so remember where loop.steps[0] sits. */
export function recordLoopPosition(loop: MainLoopStepFamilyCtx, step: OracleEffectStep): void {
  if (bases.has(loop)) return;
  let offset = loop.steps.indexOf(step);
  if (offset < 0) offset = loop.steps.findIndex((entry: any) => entry?.kind === step.kind && (entry as any).raw === (step as any).raw);
  bases.set(loop, loop.stepIndex - Math.max(0, offset));
}

export function currentLoopOffset(loop: MainLoopStepFamilyCtx): number {
  return loop.stepIndex - (bases.get(loop) ?? 0);
}

export function followingSteps(loop: MainLoopStepFamilyCtx): OracleEffectStep[] {
  return loop.steps.slice(currentLoopOffset(loop) + 1);
}

export function setScratch(loop: MainLoopStepFamilyCtx, key: string, value: any): void {
  const bag = scratch.get(loop) ?? {};
  bag[key] = value;
  scratch.set(loop, bag);
}

export function getScratch<T = any>(loop: MainLoopStepFamilyCtx, key: string): T | undefined {
  return scratch.get(loop)?.[key];
}

export function cleanText(value: unknown): string {
  return String(value || '').replace(/\u2019/g, "'").trim().replace(/\.$/, '').toLowerCase();
}

/** Accounts for an instruction that has nothing left to do. */
export function noopStep(loop: MainLoopStepFamilyCtx, step: OracleEffectStep, message: string): undefined {
  loop.applyHandledStepResult(step, { applied: true, state: loop.nextState, log: [message] });
  return undefined;
}

/** Points "it" / "that creature" / "target ..." at one permanent. */
export function bindSinglePermanent(ctx: OracleIRExecutionContext, id: string): OracleIRExecutionContext {
  return {
    ...ctx,
    targetPermanentId: id,
    targetCreatureId: id,
    lastReferencedPermanentId: id,
    targetSpellId: undefined,
    selectorContext: {
      ...(ctx.selectorContext || {}),
      targetPermanentId: id,
      targetCreatureId: id,
      targetSpellId: undefined,
      chosenObjectIds: [id],
    },
  } as OracleIRExecutionContext;
}
