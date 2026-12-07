import { ChoiceEventType } from './choiceEventsTypes.js';
import type {
  BuildEffectProgramFromOracleIRInput,
  EffectProgramClauseRef,
  EffectProgramStep,
  EffectProgramStepGuard,
} from './effectProgram-handlers/effectProgramTypes.js';
import type { OracleEffectStep } from './oracleIR.js';

function uniqueIds(values: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(new Set(values.map((value) => String(value || '').trim()).filter(Boolean)));
}

export function isVillainousPerTargetChooseMode(step: OracleEffectStep | undefined): boolean {
  return String((step as any)?.kind || '') === 'choose_mode' && Boolean((step as any)?.perTarget);
}

export function collectVillainousPerTargetObjectIds(
  input: BuildEffectProgramFromOracleIRInput,
): string[] {
  const fromInput = uniqueIds(input.chosenObjectIds);
  if (fromInput.length > 0) return fromInput;
  const metadata = input.metadata as Record<string, unknown> | undefined;
  return uniqueIds(
    (metadata?.chosenObjectIds as unknown[])
    || (metadata?.targets as unknown[]),
  );
}

export function sortVillainousPerTargetObjectIds(
  ids: readonly string[],
  input: BuildEffectProgramFromOracleIRInput,
): string[] {
  const apnap = Array.isArray(input.apnapPlayerIds) ? input.apnapPlayerIds : [];
  const controllers = input.controllerByObjectId || {};
  if (apnap.length === 0 || ids.length <= 1) return [...ids];
  return [...ids].sort((left, right) => {
    const leftController = String(controllers[left] || '').trim();
    const rightController = String(controllers[right] || '').trim();
    const leftRank = apnap.indexOf(leftController);
    const rightRank = apnap.indexOf(rightController);
    const leftOrder = leftRank >= 0 ? leftRank : apnap.length;
    const rightOrder = rightRank >= 0 ? rightRank : apnap.length;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    return ids.indexOf(left) - ids.indexOf(right);
  });
}

function controllerForTarget(
  targetId: string,
  input: BuildEffectProgramFromOracleIRInput,
): string {
  return String(input.controllerByObjectId?.[targetId] || input.controllerId || '').trim();
}

export function appendVillainousPerTargetModeSteps(args: {
  readonly input: BuildEffectProgramFromOracleIRInput;
  readonly steps: EffectProgramStep[];
  readonly oracleStep: OracleEffectStep;
  readonly clause: EffectProgramClauseRef;
  readonly baseId: string;
  readonly guard?: EffectProgramStepGuard;
}): boolean {
  const { input, steps, oracleStep, clause, baseId, guard } = args;
  if (!isVillainousPerTargetChooseMode(oracleStep)) return false;
  const targetIds = sortVillainousPerTargetObjectIds(
    collectVillainousPerTargetObjectIds(input),
    input,
  );
  if (targetIds.length === 0) return false;

  const modes = Array.isArray((oracleStep as any).modes) ? (oracleStep as any).modes : [];
  const modeOptions = modes.map((mode: any) => {
    const label = String(mode?.label || mode?.raw || '').trim();
    return {
      id: label,
      label,
      description: String(mode?.raw || label),
    };
  }).filter((mode: { id: string }) => Boolean(mode.id));

  const firstBindingKey = `${baseId}:choice:${targetIds[0]}`;
  for (const targetId of targetIds) {
    const bindingKey = `${baseId}:choice:${targetId}`;
    const chooserId = controllerForTarget(targetId, input) || String(input.controllerId || '');
    steps.push({
      id: bindingKey,
      kind: 'choice',
      bindingKey,
      clause,
      raw: oracleStep.raw,
      guard,
      choiceRequest: {
        type: ChoiceEventType.MODE_SELECTION,
        playerId: chooserId as any,
        description: `${input.sourceName || 'Ability'}: ${(oracleStep as any).raw || 'faces a villainous choice'}`,
        mandatory: true,
        sourceId: input.sourceId,
        sourceName: input.sourceName,
        sourceImage: input.sourceImage,
        payload: {
          oracleStepKind: 'choose_mode',
          oracleStep,
          modes: modeOptions,
          minModes: 1,
          maxModes: 1,
          villainousTargetId: targetId,
          perTarget: true,
        },
      },
    });
  }

  steps.push({
    id: `${baseId}:command`,
    kind: 'command',
    clause,
    raw: oracleStep.raw,
    guard: { bindingKey: firstBindingKey, cancelledEquals: false, onFalse: 'skip' },
    command: { kind: 'oracle_ir_step', step: oracleStep },
  });
  return true;
}
