// Origin parent: rules-engine/src/effectProgram-handlers/effectProgramAppendOracleStep.ts
// Cluster moved: untargeted "up to N <type> card from your graveyard" (Druidic Ritual).
// Those returns are resolution choices after a mill, not cast targets. Effect Program
// lowers each one to a graveyard_selection choice, then runs the move with the chosen ids.
// Public entry symbols: isUntargetedUpToGraveyardReturnStep,
// graveyardUpToReturnChoiceRequest, fillGraveyardUpToReturnChoiceEvent.

import type { GameState, PlayerID } from '../../../shared/src';
import type { ChoiceEvent } from '../choiceEventsTypes';
import type { OracleEffectStep } from '../oracleIR';
import type { OracleIRExecutionContext } from '../oracleIRExecutionTypes';
import { buildMoveZoneSelectionOptions } from '../oracleIRExecutorPlayerSelectionOptions';
import { fillBlightChoiceEvent } from './effectProgramBlightChoiceEvent.js';
import type {
  BuildEffectProgramFromOracleIRInput,
  EffectProgramChoiceRequest,
  EffectProgramChoiceStep,
  EffectProgramHandlerArgs,
} from './effectProgramTypes.js';

const UNTARGETED_UP_TO_FROM_YOUR_GRAVEYARD = /^up to [a-z0-9]+ (?!target\b).+ from your graveyard$/i;

export function isUntargetedUpToGraveyardReturnStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'move_zone' || step.what.kind !== 'raw') return false;
  return UNTARGETED_UP_TO_FROM_YOUR_GRAVEYARD.test(String(step.what.text || '').trim());
}

export function graveyardUpToReturnChoiceRequest(
  input: BuildEffectProgramFromOracleIRInput,
  step: OracleEffectStep,
): EffectProgramChoiceRequest | null {
  if (!isUntargetedUpToGraveyardReturnStep(step)) return null;
  return {
    type: 'graveyard_selection',
    playerId: input.controllerId,
    description: `${input.sourceName || 'Ability'}: ${step.raw || 'Return cards from your graveyard'}`,
    mandatory: false,
    sourceId: input.sourceId,
    sourceName: input.sourceName,
    sourceImage: input.sourceImage,
    payload: {
      oracleStepKind: 'move_zone',
      oracleStep: step,
    },
  };
}

export function fillGraveyardUpToReturnChoiceEvent(
  args: EffectProgramHandlerArgs<GameState, EffectProgramChoiceStep>,
  ctx: OracleIRExecutionContext,
): ChoiceEvent | undefined {
  // The runner's first choice-event hook also serves blight creature choices.
  const blight = fillBlightChoiceEvent(args, ctx);
  if (blight) return blight;
  const request = args.step.choiceRequest;
  if (!request || String(request.type) !== 'graveyard_selection') return undefined;
  const oracleStep = (request.payload as { oracleStep?: OracleEffectStep } | undefined)?.oracleStep;
  if (!oracleStep || oracleStep.kind !== 'move_zone') return undefined;

  const built = buildMoveZoneSelectionOptions(args.state, oracleStep, ctx);
  const playerId = (built?.playerId || request.playerId || args.runtime.program.controllerId) as PlayerID;
  const selectable = new Set((built?.selectableCardIds || []).map((id) => String(id)));
  const validTargets = (built?.availableCards || [])
    .map((card) => {
      const id = String(card?.id || '').trim();
      if (!id || (selectable.size > 0 && !selectable.has(id))) return null;
      return {
        id,
        name: String(card?.name || id),
        typeLine: String(card?.type_line || card?.typeLine || ''),
        zoneOwnerId: playerId,
      };
    })
    .filter((card): card is { id: string; name: string; typeLine: string; zoneOwnerId: PlayerID } => Boolean(card));

  return {
    id: `gy-return-${Date.now()}`,
    type: 'graveyard_selection' as ChoiceEvent['type'],
    playerId,
    sourceId: request.sourceId,
    sourceName: request.sourceName,
    sourceImage: request.sourceImage,
    description: request.description,
    mandatory: false,
    timestamp: Date.now(),
    validTargets,
    minTargets: 0,
    maxTargets: Math.max(0, Number(built?.maxSelections ?? 0)),
    destination: built?.destination || 'hand',
    targetPlayerId: playerId,
    searchZone: 'graveyard',
  } as unknown as ChoiceEvent;
}
