// A step deferred as a player choice is recorded in state.oracleAutomationGaps. When a later run
// for the same source performs that step (the target was chosen, the trigger resolved), the
// record is stale: drop it. Records for steps not performed in this run stay.
// Public entry: clearPerformedPlayerChoiceGaps.

import type { GameState } from '../../shared/src';
import type { OracleEffectStep } from './oracleIR';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export function clearPerformedPlayerChoiceGaps(
  state: GameState,
  appliedSteps: readonly OracleEffectStep[],
  ctx: Pick<OracleIRExecutionContext, 'sourceId' | 'sourceName'>,
): GameState {
  const gaps = (state as any)?.oracleAutomationGaps;
  if (!Array.isArray(gaps) || gaps.length === 0 || appliedSteps.length === 0) return state;
  const sourceId = String(ctx.sourceId || '').trim();
  const sourceName = String(ctx.sourceName || '').trim().toLowerCase();
  if (!sourceId && !sourceName) return state;
  const performed = new Set(
    appliedSteps
      .map((step) => `${String(step?.kind || '')}|${String((step as any)?.raw || '').trim()}`)
      .filter((key) => !key.endsWith('|')),
  );
  if (performed.size === 0) return state;
  const kept = gaps.filter((gap: any) => {
    if (gap?.classification !== 'player_choice') return true;
    if (!performed.has(`${String(gap.stepKind || '')}|${String(gap.raw || '').trim()}`)) return true;
    const gapSourceId = String(gap.sourceId || '').trim();
    const sameSource = sourceId && gapSourceId
      ? gapSourceId === sourceId
      : Boolean(sourceName) && String(gap.sourceName || '').trim().toLowerCase() === sourceName;
    return !sameSource;
  });
  return kept.length === gaps.length ? state : ({ ...(state as any), oracleAutomationGaps: kept } as GameState);
}
