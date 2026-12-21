/**
 * AM-34: "Each creature that convoked this spell connives." (Lethal Scheme).
 * Wraps applyConniveStep so the mass convoke selector runs the single-creature connive once per
 * creature that convoked the spell (ctx.convokedCreatureIds / selectorContext.convokedCreatureIds).
 * Public: applyConniveStep (same signature as oracleIRExecutorPlayerExploreLifeDrawSteps).
 */
import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { applyConniveStep as applySingleConniveStep } from './oracleIRExecutorPlayerExploreLifeDrawSteps';

type ConniveArgs = Parameters<typeof applySingleConniveStep>;
type ConniveResult = ReturnType<typeof applySingleConniveStep>;

export function applyConniveStep(...args: ConniveArgs): ConniveResult {
  const [state, step, ctx] = args as [GameState, Extract<OracleEffectStep, { kind: 'connive' }>, OracleIRExecutionContext, ...unknown[]];
  const targetText = String((step?.target as { text?: string } | undefined)?.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!/^each creature that convoked (?:this spell|it)$/.test(targetText)) return applySingleConniveStep(...args);
  const ids = Array.from(new Set(
    [...(((ctx as any)?.selectorContext?.convokedCreatureIds as unknown[]) || []), ...(((ctx as any)?.convokedCreatureIds as unknown[]) || [])]
      .map((id) => String(id || '').trim())
      .filter(Boolean),
  ));
  const battlefieldIds = new Set(((state.battlefield || []) as any[]).map((p) => String(p?.id || '').trim()));
  const present = ids.filter((id) => battlefieldIds.has(id));
  if (present.length === 0) {
    return { applied: true, state, log: ['No creature that convoked this spell is on the battlefield'] } as ConniveResult;
  }
  let nextState = state;
  const log: string[] = [];
  let last: any = null;
  for (const id of present) {
    const perCtx = {
      ...ctx,
      targetCreatureId: id,
      targetPermanentId: id,
      selectorContext: { ...(ctx.selectorContext || {}), targetCreatureId: id, targetPermanentId: id, chosenObjectIds: undefined },
    } as OracleIRExecutionContext;
    const singleStep = { ...step, target: { kind: 'raw', text: 'this creature' } } as typeof step;
    const result: any = applySingleConniveStep(nextState, singleStep, perCtx, args[3]);
    if (result && !('message' in result) && result.state) {
      nextState = result.state;
      log.push(...(result.log || []));
      last = result;
    } else if (result?.message) {
      log.push(String(result.message));
    }
  }
  return { ...(last || {}), applied: true, state: nextState, log } as ConniveResult;
}
