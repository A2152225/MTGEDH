// server/src/state/modules/oracleIrServerZoneSync-handlers/oracleIrAnsweredChoiceGaps.ts
// An optional payment prompt ("you may pay 2 life. If you do, ...") is queued from a deferred
// player_choice gap. Once the player answers (pay or decline) the step is no longer a gap, so
// drop that deferral record from state.oracleAutomationGaps. Unsupported/ambiguous gaps stay.

import type { OracleAutomationGap } from '../../../../../shared/src/index.js';
import { reportHookFailure } from '../../../../../shared/src/hookFailureReporter.js';

type GapHolder = { oracleAutomationGaps?: OracleAutomationGap[] };

function answeredStepRaws(choiceStepJson: unknown, sourceName: string): Set<string> {
  const raws = new Set<string>();
  if (typeof choiceStepJson !== 'string' || !choiceStepJson.trim()) return raws;
  try {
    const parsed: unknown = JSON.parse(choiceStepJson);
    if (!Array.isArray(parsed)) return raws;
    for (const entry of parsed) {
      const raw = entry && typeof entry === 'object' ? (entry as { raw?: unknown }).raw : undefined;
      if (typeof raw === 'string' && raw.trim()) raws.add(raw.trim());
    }
  } catch (error) {
    reportHookFailure('oracleIr.answeredChoiceGaps.parseChoiceSteps', error, {
      source: 'oracleIrAnsweredChoiceGaps',
      cardName: sourceName,
    });
  }
  return raws;
}

export function clearAnsweredPlayerChoiceGaps(state: unknown, stepData: Record<string, unknown>): void {
  if (!state || typeof state !== 'object') return;
  const holder = state as GapHolder;
  const gaps = holder.oracleAutomationGaps;
  if (!Array.isArray(gaps) || gaps.length === 0) return;
  const sourceName = String(stepData.oracleIrSourceName || stepData.sourceName || '').trim();
  const raws = answeredStepRaws(stepData.oracleIrChoiceStepJson, sourceName);
  if (raws.size === 0) return;
  const sourceId = String(stepData.oracleIrSourceId || stepData.sourceId || '').trim();
  const kept = gaps.filter((gap) => !(
    gap.classification === 'player_choice'
    && raws.has(String(gap.raw || '').trim())
    && (!sourceId || !gap.sourceId || String(gap.sourceId) === sourceId)
  ));
  if (kept.length !== gaps.length) holder.oracleAutomationGaps = kept;
}
