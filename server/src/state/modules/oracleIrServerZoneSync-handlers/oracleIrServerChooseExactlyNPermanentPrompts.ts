// "Choose exactly two creatures you control" (Spry and Mighty and similar):
// mid-resolution player_choice, queued as TARGET_SELECTION with min=max=N.
// Public entry: buildChooseExactlyNPermanentPrompt.

import type { PlayerID } from '../../../../../shared/src/index.js';
import type { OracleEffectStep } from '../../../../../rules-engine/src/oracleIR.js';
import {
  listChooseExactlyNPermanentOptions,
  parseChooseExactlyNPermanentChoice,
} from '../../../../../rules-engine/src/oracleIRChooseExactlyNPermanentChoice.js';
import { ResolutionStepType } from '../../resolution/index.js';

export function buildChooseExactlyNPermanentPrompt(
  state: any,
  step: Extract<OracleEffectStep, { kind: 'player_choice' }>,
  params: { controller: PlayerID; sourceName: string; sourceId?: string },
): Record<string, unknown> | null {
  if (step.kind !== 'player_choice') return null;
  const parsed = parseChooseExactlyNPermanentChoice(String((step as any).raw || ''));
  if (!parsed) return null;

  const options = listChooseExactlyNPermanentOptions(state, String(params.controller), parsed);
  if (options.length < parsed.count) return null;

  return {
    type: ResolutionStepType.TARGET_SELECTION,
    playerId: params.controller,
    description: `${params.sourceName}: ${String((step as any).raw || 'Choose permanents')}`,
    mandatory: step.optional !== true,
    sourceId: params.sourceId,
    sourceName: params.sourceName,
    validTargets: options.map((option) => ({ id: option.id, name: option.label, type: parsed.permanentKind })),
    targetTypes: parsed.permanentKind === 'creature' ? ['creature'] : ['permanent'],
    minTargets: parsed.count,
    maxTargets: parsed.count,
    targetDescription: String((step as any).raw || ''),
    oracleIrChoiceStepJson: JSON.stringify([step]),
    oracleIrControllerId: params.controller,
    oracleIrSourceId: params.sourceId,
    oracleIrSourceName: params.sourceName,
    oracleIrPlayerChoiceKind: step.choice,
  };
}
