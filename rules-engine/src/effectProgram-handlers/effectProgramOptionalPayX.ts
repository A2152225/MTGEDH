// Origin parent: effectProgram-handlers/effectProgramAppendOracleStep.ts
// Cluster: optional "you may pay {X}. If you do, ..." (Decree of Justice, Rise of the Hobgoblins).
// Public entries: isOptionalPayXManaStep, appendOptionalPayXManaSteps.
// Leaf must not import effectProgram.ts or effectProgram-handlers/index.ts.

import type { OracleEffectStep } from '../oracleIR';
import { ChoiceEventType } from '../choiceEventsTypes';
import type {
  BuildEffectProgramFromOracleIRInput,
  EffectProgramClauseRef,
  EffectProgramStep,
} from './effectProgramTypes.js';
import { isLifeGainedBoundedManaPayment } from './effectProgramLifeBoundedManaPayment.js';

/** Optional payment whose only variable is X. Life-gained caps stay on their own prompt. */
export function isOptionalPayXManaStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'pay_mana' || step.optional !== true) return false;
  if (isLifeGainedBoundedManaPayment(step)) return false;
  const mana = String((step as { mana?: string }).mana || '').replace(/\s+/g, '').toUpperCase();
  return mana === '{X}';
}

export function appendOptionalPayXManaSteps(args: {
  readonly input: BuildEffectProgramFromOracleIRInput;
  readonly steps: EffectProgramStep[];
  readonly oracleStep: OracleEffectStep;
  readonly clause: EffectProgramClauseRef;
  readonly baseId: string;
}): boolean {
  if (!isOptionalPayXManaStep(args.oracleStep)) return false;

  const bindingKey = `${args.baseId}:x`;
  args.steps.push({
    id: `${args.baseId}:x-choice`,
    kind: 'choice',
    bindingKey,
    clause: args.clause,
    raw: args.oracleStep.raw,
    choiceRequest: {
      type: ChoiceEventType.X_VALUE_SELECTION,
      playerId: args.input.controllerId,
      description: `${args.input.sourceName || 'Ability'}: You may pay {X}. Choose X, or cancel to decline.`,
      mandatory: false,
      sourceId: args.input.sourceId,
      sourceName: args.input.sourceName,
      sourceImage: args.input.sourceImage,
      payload: {
        oracleStepKind: 'pay_mana',
        oracleStep: args.oracleStep,
        minX: 0,
        costPerX: '{1}',
      },
    },
  });
  args.steps.push({
    id: `${args.baseId}:command`,
    kind: 'command',
    clause: args.clause,
    raw: args.oracleStep.raw,
    guard: { bindingKey, cancelledEquals: false, onFalse: 'skip' },
    command: { kind: 'oracle_ir_step', step: args.oracleStep },
  });
  return true;
}
