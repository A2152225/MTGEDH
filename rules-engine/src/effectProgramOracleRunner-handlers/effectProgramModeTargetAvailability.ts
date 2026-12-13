/**
 * CR 700.2a / 603.3c: a mode whose target has no legal choice can't be chosen. A modal ability whose mode targets a
 * card in a graveyard ("Return target Hero creature card from your graveyard to your hand", Avengers Quinjet) drops
 * that mode from the mode prompt while the graveyard has no such card, instead of offering a target prompt with no
 * legal target. Only graveyard-card mode targets are checked here; battlefield mode targets keep their own prompts.
 */
import type { GameState } from '../../../shared/src';
import { ChoiceEventType } from '../choiceEventsTypes';
import type { EffectProgramRuntime } from '../effectProgram';
import { buildGraveyardCardTargetOptions, readGraveyardCardTargetPhrase } from './effectProgramOracleRunnerGraveyardTargetOptions';

export function dropModesWithoutLegalGraveyardTargets(
  state: GameState,
  runtime: EffectProgramRuntime<GameState>,
  stepId: string,
  payload: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const modes = Array.isArray((payload as any)?.modes) ? ((payload as any).modes as unknown[]) : [];
  if (modes.length < 2) return undefined;
  const base = String(stepId || '').replace(/:choice$/, '');
  if (!base || base === String(stepId || '')) return undefined;
  const steps = (runtime?.program?.steps || []) as readonly any[];
  const controllerId = String(runtime?.program?.controllerId || '');
  const blocked = new Set<number>();
  modes.forEach((_mode, index) => {
    const target = steps.find((step) => String(step?.id || '') === base + ':mode-' + index + ':target');
    if (!target || String(target.choiceRequest?.type || '') !== ChoiceEventType.TARGET_SELECTION) return;
    const oracleStep = (target.choiceRequest?.payload as any)?.oracleStep;
    const text = String(oracleStep?.target?.text || oracleStep?.raw || '').toLowerCase();
    const phrase = readGraveyardCardTargetPhrase(text);
    if (!phrase) return;
    if (buildGraveyardCardTargetOptions(state, controllerId, phrase).length === 0) blocked.add(index);
  });
  if (blocked.size === 0) return undefined;
  const kept = modes.filter((_mode, index) => !blocked.has(index));
  const minModes = Number((payload as any).minModes ?? 1);
  if (kept.length === 0 || kept.length < minModes) return undefined;
  const maxModes = Number((payload as any).maxModes ?? kept.length);
  return { ...payload, modes: kept, maxModes: Math.min(Number.isFinite(maxModes) ? maxModes : kept.length, kept.length) };
}
