// Builds the creature choice for a blight step inside an Effect Program.
// With at most one eligible creature there is nothing to decide, so the choice is answered automatically
// and the blight command applies (or skips) as usual.
// Public: fillBlightChoiceEvent.

import type { GameState } from '../../../shared/src';
import { ChoiceEventType, type ChoiceEvent } from '../choiceEventsTypes';
import type { OracleEffectStep } from '../oracleIR';
import type { OracleIRExecutionContext } from '../oracleIRExecutionTypes';
import { collectBlightTargetSelectionConfigs } from '../oracleIRExecutorKeywordStepHandlers';
import { createOracleIRContextWithEffectProgramBindings } from '../effectProgramOracleRunner-handlers/effectProgramOracleRunnerContextBindings';
import { isBlightChoiceStep } from './effectProgramBlightChoice.js';
import type { EffectProgramChoiceStep, EffectProgramHandlerArgs } from './effectProgramTypes.js';

let sequence = 0;

export function fillBlightChoiceEvent(
  args: EffectProgramHandlerArgs<GameState, EffectProgramChoiceStep>,
  ctx: OracleIRExecutionContext,
): ChoiceEvent | undefined {
  const request = args.step.choiceRequest;
  if (!request || !isBlightChoiceStep(args.step)) return undefined;
  const step = (request.payload as any).oracleStep as Extract<OracleEffectStep, { kind: 'blight' }>;
  const config = collectBlightTargetSelectionConfigs(args.state, step, createOracleIRContextWithEffectProgramBindings(ctx, args.runtime))[0];
  const validTargets = [...(config?.validTargets || [])];
  const n = config?.count || 0;
  return {
    id: `effect-choice-blight-${Date.now()}-${++sequence}`,
    type: ChoiceEventType.TARGET_SELECTION,
    playerId: config?.playerId || request.playerId,
    sourceId: request.sourceId,
    sourceName: request.sourceName,
    sourceImage: request.sourceImage,
    description: `${request.sourceName || 'Ability'}: Blight ${n} - choose a creature you control to put ${n} -1/-1 counter${n === 1 ? '' : 's'} on.`,
    mandatory: true,
    timestamp: Date.now(),
    validTargets,
    targetTypes: ['creature'],
    minTargets: 1,
    maxTargets: 1,
    targetDescription: 'creature you control',
    ...(validTargets.length <= 1 ? { autoResolvedSelections: validTargets.map((target) => target.id) } : {}),
  } as unknown as ChoiceEvent;
}
