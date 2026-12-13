// Effect Program lowering for a conditional's elseSteps ("If C, A. Otherwise, B.").
// Origin parent: effectProgram-handlers/effectProgramAppendOracleStep.ts (conditional branch).
// The condition's false edge enters the else branch; the then branch ends in a jump step past it.
// Public entry symbols: EFFECT_PROGRAM_BRANCH_JUMP, conditionalElseSteps, appendConditionalElseBranch.
// Leaf must not import effectProgram.ts or effectProgram-handlers/index.ts.

import type { OracleEffectStep } from '../oracleIR';
import type { EffectProgramClauseRef, EffectProgramStep } from './effectProgramTypes.js';

/** Condition kind that is always false: runEffectProgram follows its onFalse skip without evaluating. */
export const EFFECT_PROGRAM_BRANCH_JUMP = 'effect_program_branch_jump';

export function conditionalElseSteps(step: OracleEffectStep): readonly OracleEffectStep[] {
  const elseSteps = (step as { elseSteps?: readonly OracleEffectStep[] }).elseSteps;
  return step.kind === 'conditional' && Array.isArray(elseSteps) ? elseSteps : [];
}

/**
 * "You may A if C. Otherwise, B." (Matter Reshaper): declining A also takes B, so the jump past B only
 * runs when the may was answered yes. "If C, you may A. Otherwise, B." keeps B for a false C only.
 */
function declineTakesOtherwise(step: Extract<OracleEffectStep, { kind: 'conditional' }>, thenEntryId: string): boolean {
  return /^you may\b/i.test(String(step.raw || '').trim())
    && step.steps.length === 1
    && (step.steps[0] as { optional?: boolean }).optional === true
    && thenEntryId.endsWith(':may-choice');
}

export function appendConditionalElseBranch(args: {
  readonly steps: EffectProgramStep[];
  readonly oracleStep: Extract<OracleEffectStep, { kind: 'conditional' }>;
  readonly elseSteps: readonly OracleEffectStep[];
  readonly clause: EffectProgramClauseRef;
  readonly baseId: string;
  readonly afterConditionalStepId: string;
  readonly thenEntryId: string;
  readonly firstLoweredId: (baseId: string, step: OracleEffectStep) => string;
  readonly append: (step: OracleEffectStep, baseId: string, branchIndex: number, skipTargetStepId: string) => void;
}): void {
  const { steps, oracleStep, elseSteps, clause, baseId, afterConditionalStepId } = args;
  steps.push({
    id: baseId + ':then-done',
    kind: 'condition',
    clause,
    raw: oracleStep.raw,
    condition: { kind: EFFECT_PROGRAM_BRANCH_JUMP, raw: 'skip otherwise branch' },
    onFalse: { action: 'skip_to_step', stepId: afterConditionalStepId },
    onUnknown: 'continue',
    ...(declineTakesOtherwise(oracleStep, args.thenEntryId)
      ? { guard: { bindingKey: baseId + ':then-0:may', selectionIncludes: 'yes', onFalse: 'skip' as const } }
      : {}),
  });
  elseSteps.forEach((elseStep, index) => {
    const nextElse = elseSteps[index + 1];
    args.append(
      elseStep,
      baseId + ':else-' + index,
      oracleStep.steps.length + index,
      nextElse ? args.firstLoweredId(baseId + ':else-' + (index + 1), nextElse) : afterConditionalStepId,
    );
  });
}
