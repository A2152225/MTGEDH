import { ChoiceEventType, type ChoiceResponse } from './choiceEventsTypes.js';
import type { EffectProgramRuntime } from './effectProgram-handlers/effectProgramTypes.js';
import type { GameState } from '../../shared/src';

function readFirstSelection(response: ChoiceResponse | undefined): string {
  if (!response || response.cancelled) return '';
  const selections = Array.isArray((response as any).selections) ? (response as any).selections : [];
  const first = selections.find((value: unknown) => String(value || '').trim());
  return String(first || '').trim();
}

export function findVillainousPerTargetChoices(
  runtime: EffectProgramRuntime<GameState>,
): Readonly<Record<string, string>> {
  const choices: Record<string, string> = {};
  for (const step of runtime.program.steps) {
    if (step.kind !== 'choice') continue;
    const choiceType = String((step as any).choiceEvent?.type || (step as any).choiceRequest?.type || '');
    if (choiceType !== ChoiceEventType.MODE_SELECTION) continue;
    const payload = ((step as any).choiceRequest?.payload || (step as any).choiceEvent?.payload || {}) as Record<string, unknown>;
    const targetId = String(payload.villainousTargetId || '').trim();
    if (!targetId) continue;
    const selected = readFirstSelection(runtime.bindings[step.bindingKey] as ChoiceResponse | undefined);
    if (selected) choices[targetId] = selected;
  }
  return choices;
}
