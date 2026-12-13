// Origin: effectProgramResolutionService / effectProgramReplayRestore.
// Persist a paused Oracle command frame (outcomePromptPayload), attach it
// privately on replay (attachOutcomeContinuation), and validate before resume.
import type { EffectProgramRuntime } from '../../../../rules-engine/src/effectProgram.js';
import type { OracleIRExecutionContext } from '../../../../rules-engine/src/oracleIRExecutionTypes.js';
import type { OracleEffectStepThisWayBinding } from '../../../../rules-engine/src/oracleIRThisWayBinding.js';
import { PROGRAM_OUTCOMES } from '../../../../rules-engine/src/effectProgramOracleRunner-handlers/effectProgramOracleRunnerOutcomes.js';
import * as bindingKeys from '../../../../rules-engine/src/effectProgramOracleRunner-handlers/effectProgramOracleRunnerBindingKeys.js';
import type { EffectProgramOracleIrBridgeConfig } from '../modules/oracleIrEffectProgramBridge.js';
import type { ResolutionStep } from '../resolution/index.js';
import type { EffectProgramQueueMetadata } from './effectProgramQueueAdapter.js';

const continuation = Symbol('oracleIrContinuation');
const knownBindings = [PROGRAM_OUTCOMES, ...Object.values(bindingKeys)];

export function outcomePromptPayload(
  step: ResolutionStep, runtime: EffectProgramRuntime, bridge?: EffectProgramOracleIrBridgeConfig,
) {
  if (!bridge) return;
  const { program, cursor } = runtime;
  // A prompt can also precede the first producer on a now-popped trigger.
  if (!runtime.bindings[PROGRAM_OUTCOMES] && !program.steps.slice(cursor).some(item => {
    if (item.kind === 'condition') return item.thisWayAntecedentStepIndex !== undefined;
    if (item.kind !== 'command' || item.command.kind !== 'oracle_ir_step') return false;
    return (item.command as { step?: OracleEffectStepThisWayBinding }).step?.thisWayAntecedentStepIndex !== undefined;
  })) return;
  const keys = new Set(knownBindings);
  for (const item of program.steps) {
    if (item.kind === 'choice') keys.add(item.bindingKey);
  }
  const bindings = Object.fromEntries(Object.entries(runtime.bindings).filter(([key]) => keys.has(key)));
  const ir = bridge.irCtx;
  // Keep announcement and selector inputs, never the server bridge, callbacks,
  // previous game state, or the stack object embedded in program.metadata.
  const context: OracleIRExecutionContext = {
    controllerId: bridge.controller, sourceId: bridge.sourceId, sourceName: bridge.sourceName,
    sourceObjectType: ir.sourceObjectType, deferStackSpellCopiesToServer: true,
    targetPlayerId: ir.targetPlayerId, targetOpponentId: ir.targetOpponentId, targetOwnerId: ir.targetOwnerId,
    abilityTargetPlayerId: ir.abilityTargetPlayerId, chosenObjectIds: ir.chosenObjectIds,
    targetPermanentId: ir.targetPermanentId, targetCreatureId: ir.targetCreatureId, targetSpellId: ir.targetSpellId,
    selectorContext: ir.selectorContext, resolutionInputs: ir.resolutionInputs,
    xValue: ir.xValue, referenceAmount: ir.referenceAmount, currentStepIndex: ir.currentStepIndex,
    sourceManaSpentTotal: ir.sourceManaSpentTotal, sourceManaColorsSpent: ir.sourceManaColorsSpent,
    countersRemovedThisWay: ir.countersRemovedThisWay, lastSacrificedPermanents: ir.lastSacrificedPermanents,
    lastDiscardedCards: ir.lastDiscardedCards, alternateCostPaid: ir.alternateCostPaid,
    paidAlternateCostRaw: ir.paidAlternateCostRaw, damagedPlayerId: ir.damagedPlayerId,
    eachOfThoseOpponents: ir.eachOfThoseOpponents, playersWhoDidThisWay: ir.playersWhoDidThisWay,
  };
  return {
    oracleIrContinuation: {
      stepId: step.id, playerId: step.playerId, cursor, bindings, context,
      selectedModeIds: bridge.selectedModeIds,
      spellId: (step as { spellId?: string }).spellId,
      program: { ...program, metadata: { family: program.metadata?.family } },
    },
  };
}

type Frame = NonNullable<ReturnType<typeof outcomePromptPayload>>['oracleIrContinuation'];

export function attachOutcomeContinuation(step: ResolutionStep, frame: unknown) {
  // Queue completion returns this same object. Keep private data out of
  // JSON, public queue views, and spreads into later prompt snapshots.
  if (frame) Object.defineProperty(step, continuation, { value: frame });
}

export function readOutcomeContinuation(step: ResolutionStep, metadata: EffectProgramQueueMetadata) {
  const frame = (step as ResolutionStep & { [continuation]?: Frame })[continuation];
  if (!frame) return;
  const choice = frame.program?.steps?.[metadata.effectProgramCursor];
  const outcomes = frame.bindings?.[PROGRAM_OUTCOMES] as { programId: string; entries: unknown[] } | undefined;
  if (outcomes && (outcomes.programId !== metadata.effectProgramId || !Array.isArray(outcomes.entries))) return null;
  if (frame.stepId !== step.id || frame.playerId !== step.playerId || frame.cursor !== metadata.effectProgramCursor
    || frame.program?.id !== metadata.effectProgramId || frame.context?.controllerId !== frame.program.controllerId
    || choice?.kind !== 'choice' || choice.id !== metadata.effectProgramStepId
    || choice.bindingKey !== metadata.effectProgramBindingKey || !frame.bindings) return null;
  return frame;
}
