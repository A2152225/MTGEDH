// Linked follow-up instructions resolved just before a main-loop step runs:
//  - "Choose a <permanent> at random" followed by "that creature" / "destroy all other ..." / "destroy the rest".
//  - "Choose a <permanent> ..., then each other player chooses a ... that hasn't been chosen this way."
//  - "<Destroy>. They can't be regenerated" left over after a conditional destroy.
//  - "Prevent all damage that would be dealt to those permanents this turn" after a group grant.
//  - Targets carried across an unless-pay pause.
// Step kind and raw text are kept, because completeness checks match on them.
// Public: prepareLinkedFollowupStep (undefined = handled).
import { bindFilterStatScope } from './oracleIRFilterPowerToughness';
import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import { createTargetAllDamagePreventionEffect, registerDamagePreventionEffect } from './oracleIRDamagePrevention';
import { bindUnlessPaysForEachStackContext, stripUnlessPaysChoiceFromContext } from './oracleIRExecutorUnlessPaysForEachPermanents';
import { prepareRemovedThisWayCounters } from './oracleIRRemovedThisWayTokenCounters';
import { prepareConditionalEntryRiders } from './oracleIRConditionalEntryRiders';
import { prepareChooseThenKeepRest } from './oracleIRChoosePermanentKeeper';
import { bindSinglePermanent, currentLoopOffset, followingSteps, getScratch, noopStep, recordLoopPosition, setScratch } from './oracleIRLinkedStepUtils';

const CANT_REGENERATE = /^(?:then )?(?:it|they|that (?:permanent|creature|artifact|enchantment|land|planeswalker)|those (?:permanents|creatures|artifacts|enchantments|lands|planeswalkers)) can.?t be regenerated\.?$/i;
const PLURAL_RECIPIENTS = /^(?:those (?:permanents|creatures|planeswalkers)|them)$/i;

function text(step: any): string {
  return String(step?.raw || '').replace(/\u2019/g, "'").trim();
}

function lastDestroyIndex(steps: readonly any[]): number {
  const last = steps.length - 1;
  return last >= 0 && steps[last]?.kind === 'destroy' ? last : -1;
}

function withCantRegenerate(step: any): any | null {
  if (step?.kind === 'destroy') return step.cantBeRegenerated ? null : { ...step, cantBeRegenerated: true };
  if (step?.kind === 'conditional' && Array.isArray(step.steps) && lastDestroyIndex(step.steps) >= 0) {
    const inner = step.steps.map((child: any, i: number) => (i === step.steps.length - 1 ? { ...child, cantBeRegenerated: true } : child));
    return { ...step, steps: inner };
  }
  return null;
}

function endsInDestroy(step: any): boolean {
  if (step?.kind === 'destroy') return true;
  return step?.kind === 'conditional' && Array.isArray(step.steps) && lastDestroyIndex(step.steps) >= 0;
}

function grantSignature(perm: any): string {
  return JSON.stringify([perm?.grantedAbilities ?? null, perm?.temporaryEffects ?? null, perm?.temporaryAbilities ?? null, perm?.keywords ?? null]);
}

export function prepareLinkedFollowupStep(loop: MainLoopStepFamilyCtx, original: OracleEffectStep): OracleEffectStep | undefined {
  recordLoopPosition(loop, original);
  bindFilterStatScope(loop);
  let step: any = original;
  if (step.nothingToApply) return noopStep(loop, step, 'Nothing to apply: ' + text(step));

  // One object of a "for each spell and ability" unless-pay iteration (split when the prompt was queued).
  if (step.carriedStackId) {
    let ctx: any = loop.currentCtx;
    if (getScratch(loop, 'stackIteration')) ctx = stripUnlessPaysChoiceFromContext(ctx);
    setScratch(loop, 'stackIteration', true);
    const id = String(step.carriedStackId);
    if (!(loop.nextState.stack || []).some((item: any) => String(item?.id) === id)) return noopStep(loop, step, 'No longer on the stack: ' + text(step));
    loop.currentCtx = bindUnlessPaysForEachStackContext(ctx, id);
  }

  // A target announced for this instruction before an unless-pay prompt paused the resolution.
  if (step.carriedTarget) {
    const id = String(step.carriedTarget.id || '');
    const alive = id && (loop.nextState.battlefield || []).some((perm: any) => String(perm?.id) === id);
    if (!alive) return noopStep(loop, step, 'No chosen target for: ' + text(step));
    loop.currentCtx = bindSinglePermanent(loop.currentCtx, id);
  }

  const next: any = followingSteps(loop)[0];
  if (next && CANT_REGENERATE.test(text(next))) step = withCantRegenerate(step) ?? step;
  if (CANT_REGENERATE.test(text(step)) && step.kind !== 'destroy') {
    const previous = loop.steps[currentLoopOffset(loop) - 1];
    if (endsInDestroy(previous)) return noopStep(loop, step, 'Cannot be regenerated: ' + text(step));
  }

  // Remember the board before a group grant, so "those permanents" names exactly what it affected.
  if (next?.kind === 'prevent_damage' && step.kind === 'grant_temporary_ability'
    && PLURAL_RECIPIENTS.test(String(next.recipientTarget?.text || '').trim())) {
    const before: Record<string, string> = {};
    for (const perm of (loop.nextState.battlefield || []) as any[]) before[String(perm.id)] = grantSignature(perm);
    setScratch(loop, 'grantSnapshot', before);
  }
  if (step.kind === 'prevent_damage' && step.amount === 'all' && !step.target
    && PLURAL_RECIPIENTS.test(String(step.recipientTarget?.text || '').trim())) {
    const ctx: any = loop.currentCtx;
    const before = getScratch<Record<string, string>>(loop, 'grantSnapshot');
    if (before) {
      const ids = ((loop.nextState.battlefield || []) as any[])
        .filter((perm) => before[String(perm.id)] !== undefined && before[String(perm.id)] !== grantSignature(perm))
        .map((perm) => String(perm.id));
      let state = loop.nextState;
      for (const id of ids) {
        state = registerDamagePreventionEffect(state, createTargetAllDamagePreventionEffect({
          state, sourceId: ctx.sourceId, sourceName: ctx.sourceName, controllerId: ctx.controllerId,
          targetPermanentId: id, description: 'Prevent all damage to ' + id + ' this turn',
        }));
      }
      setScratch(loop, 'grantSnapshot', undefined);
      loop.applyHandledStepResult(step, { applied: true, state, log: ['Prevent damage to ' + ids.length + ' permanent(s): ' + text(step)] });
      return undefined;
    }
  }

  step = prepareConditionalEntryRiders(loop, step);
  if (!step) return undefined;
  const counted = prepareRemovedThisWayCounters(loop, step);
  if (!counted) return undefined;
  return prepareChooseThenKeepRest(loop, counted);
}
