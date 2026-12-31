// Lowers a blight step inside an Effect Program to a creature choice followed by the blight command,
// the same shape populate uses. The command keeps the "may" guard so a declined blight still reads as declined.
// Public: appendBlightChoiceSteps, isBlightChoiceStep, blightChoiceForCurrentCommand.

import type { ChoiceResponse } from '../choiceEventsTypes';
import type { OracleEffectStep } from '../oracleIR';
import { normalizeChoiceResponseSelections } from '../effectProgramOracleRunner-handlers/effectProgramOracleRunnerChoiceNormalize';
import type {
  BuildEffectProgramFromOracleIRInput,
  EffectProgramClauseRef,
  EffectProgramRuntime,
  EffectProgramStep,
  EffectProgramStepGuard,
} from './effectProgramTypes.js';

const SINGLE_PLAYER_KINDS = new Set(['you', 'target_player', 'target_opponent']);

export function isBlightChoiceStep(step: EffectProgramStep | undefined): boolean {
  return step?.kind === 'choice' && (step.choiceRequest?.payload as any)?.oracleStepKind === 'blight';
}

export function appendBlightChoiceSteps(args: {
  readonly input: BuildEffectProgramFromOracleIRInput;
  readonly steps: EffectProgramStep[];
  readonly oracleStep: OracleEffectStep;
  readonly clause: EffectProgramClauseRef;
  readonly baseId: string;
  readonly guard?: EffectProgramStepGuard;
}): boolean {
  const { input, steps, oracleStep, clause, baseId, guard } = args;
  if (oracleStep.kind !== 'blight' || !SINGLE_PLAYER_KINDS.has(String((oracleStep as any).who?.kind || ''))) return false;
  const bindingKey = `${baseId}:choice`;
  steps.push({
    id: bindingKey,
    kind: 'choice',
    bindingKey,
    clause,
    raw: oracleStep.raw,
    guard,
    choiceRequest: {
      type: 'target_selection',
      playerId: input.controllerId,
      description: `${input.sourceName || 'Ability'}: ${oracleStep.raw || 'Blight'}`,
      // Any "may" was already accepted, so a creature must now be chosen.
      mandatory: true,
      sourceId: input.sourceId,
      sourceName: input.sourceName,
      sourceImage: input.sourceImage,
      payload: { oracleStepKind: 'blight', oracleStep, targetTypes: ['creature'], minTargets: 1, maxTargets: 1 },
    },
  });
  steps.push({ id: `${baseId}:command`, kind: 'command', clause, raw: oracleStep.raw, guard, command: { kind: 'oracle_ir_step', step: oracleStep } });
  return true;
}

/** The creature chosen for the blight command now running; later commands never see it. */
export function blightChoiceForCurrentCommand(runtime: EffectProgramRuntime<unknown>): string | undefined {
  const steps = runtime.program.steps;
  const current = steps[runtime.cursor] as any;
  const choice = steps[runtime.cursor - 1];
  if (current?.kind !== 'command' || current.command?.step?.kind !== 'blight' || !isBlightChoiceStep(choice)) return undefined;
  const response = runtime.bindings[(choice as any).bindingKey] as ChoiceResponse | undefined;
  if (!response || response.cancelled) return undefined;
  return normalizeChoiceResponseSelections(response)[0] || undefined;
}
