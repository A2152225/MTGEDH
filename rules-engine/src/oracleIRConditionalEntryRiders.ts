// "You may pay {2}{B}. If you do, return a creature card ... to the battlefield. It gains haste.
// Exile that card at the beginning of your next end step." (Kheru Lich Lord): the parser leaves the
// pronoun riders after the conditional, so they lost their antecedent and landed on the source.
// Bind them to the one permanent the conditional put onto the battlefield; when it put nothing
// there, the riders have nothing to apply to.
// Public: prepareConditionalEntryRiders (undefined = handled), isEntryRider, isGraveyardEntry, asEntryRider.
import type { OracleEffectStep } from './oracleIR';
import type { MainLoopStepFamilyCtx } from './oracleIRExecutorMainLoopStepTypes';
import { cleanText, followingSteps, getScratch, noopStep, setScratch } from './oracleIRLinkedStepUtils';

const KEY = 'conditionalEntryRiders';
const PRONOUN = /^(?:it|that card|that creature|that permanent)$/;

export function isEntryRider(step: any): boolean {
  if (step?.kind === 'schedule_delayed_battlefield_action') return PRONOUN.test(cleanText(step.object?.text));
  if (step?.kind === 'grant_temporary_ability' || step?.kind === 'grant_leave_battlefield_replacement') return PRONOUN.test(cleanText(step.target?.text));
  return false;
}

function isConditionalGraveyardEntry(step: any): boolean {
  if (step?.kind !== 'conditional' || !Array.isArray(step.steps) || (step.elseSteps?.length ?? 0) > 0) return false;
  const last = step.steps[step.steps.length - 1];
  return isGraveyardEntry(last);
}

export function isGraveyardEntry(step: any): boolean {
  return step?.kind === 'move_zone' && step.to === 'battlefield' && /\bgraveyard\b/.test(cleanText(step.what?.text));
}

const boardIds = (loop: MainLoopStepFamilyCtx) => ((loop.nextState.battlefield || []) as any[]).map((p) => String(p?.id || ''));

export function prepareConditionalEntryRiders(loop: MainLoopStepFamilyCtx, step: OracleEffectStep): OracleEffectStep | undefined {
  const s: any = step;
  if (isConditionalGraveyardEntry(s) && isEntryRider(followingSteps(loop)[0])) {
    setScratch(loop, KEY, { before: new Set(boardIds(loop)) });
    return step;
  }
  const link = getScratch<{ before: Set<string>; entered?: string[] }>(loop, KEY);
  if (!link) return step;
  if (!isEntryRider(s)) {
    setScratch(loop, KEY, undefined);
    return step;
  }
  link.entered ??= boardIds(loop).filter((id) => !link.before.has(id));
  if (link.entered.length === 0) return noopStep(loop, step, 'No permanent entered for: ' + String(s.raw || ''));
  if (link.entered.length !== 1) return step;
  loop.lastMovedBattlefieldPermanentIds = [...link.entered];
  loop.currentCtx = { ...loop.currentCtx, lastMovedBattlefieldPermanentIds: [...link.entered] };
  return asEntryRider(step);
}

/** "It gains flying, trample, and haste." has no duration: it lasts while that permanent stays. */
export function asEntryRider(step: OracleEffectStep): OracleEffectStep {
  const s: any = step;
  if (s.kind !== 'grant_temporary_ability' || /\b(?:until|this turn|this combat|for as long as)\b/.test(cleanText(s.raw))) return step;
  if (Array.isArray(s.abilities) && s.abilities.length) return { ...s, duration: 'indefinite' } as OracleEffectStep;
  const keywords = Array.isArray(s.effectText) ? s.effectText : [];
  if (!keywords.length || !keywords.every((k: unknown) => /^[a-z]+(?: strike)?$/i.test(String(k)))) return step;
  return { ...s, duration: 'indefinite', abilities: keywords, effectText: [] } as OracleEffectStep;
}
