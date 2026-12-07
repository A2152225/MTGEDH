// server/src/state/modules/reflexiveWhenYouDoUnqueuedGap.ts
// The Oracle IR executor hands a reflexive "When you do, ..." clause (CR 603.12) to the server as
// applied. When no server path actually puts the follow-up on the stack, record an automation gap
// instead of letting the result read as a success.

import type { OracleAutomationGap } from '../../../../shared/src/index.js';
import { isReflexiveSacrificedCreatureDamageText } from './triggerReflexiveSacrificeDamageQueueUtils.js';

const MAX_GAPS = 250;
export const REFLEXIVE_WHEN_YOU_DO_NOT_QUEUED = 'reflexive_when_you_do_not_queued';

type ReflexiveStepLike = { kind?: string; timing?: string; raw?: string; effect?: string };

export function recordUnqueuedReflexiveWhenYouDoGaps(
  state: any,
  steps: readonly ReflexiveStepLike[],
  params: { controller?: string; sourceName?: string; sourceId?: string; triggerItem?: any },
): void {
  if (!state || !Array.isArray(steps) || steps.length === 0) return;
  // Trigger-level reflexive riders are queued by the trigger rider path, not from this result.
  if (params.triggerItem?.reflexiveWhenYouDo) return;
  const turnNumber = Number.isFinite(Number(state.turnNumber)) ? Number(state.turnNumber) : undefined;
  const sourceId = String(params.sourceId || params.triggerItem?.source || params.triggerItem?.permanentId || '').trim() || undefined;
  const sourceName = String(params.sourceName || params.triggerItem?.sourceName || '').trim() || undefined;
  const existing: OracleAutomationGap[] = Array.isArray(state.oracleAutomationGaps) ? state.oracleAutomationGaps : [];
  const added: OracleAutomationGap[] = [];
  steps.forEach((step, index) => {
    const raw = String(step?.raw || step?.effect || '').trim();
    // Sacrificed-creature damage reflexives run inline / via their own queue.
    if (!raw || isReflexiveSacrificedCreatureDamageText(`${step?.raw || ''} ${step?.effect || ''}`)) return;
    const duplicate = [...existing, ...added].some((gap: any) =>
      gap?.reasonCode === REFLEXIVE_WHEN_YOU_DO_NOT_QUEUED
      && String(gap?.raw || '') === raw
      && String(gap?.sourceId || '') === String(sourceId || '')
      && gap?.turnNumber === turnNumber);
    if (duplicate) return;
    const timestamp = Date.now();
    added.push({
      id: `${state.id}:oracle-gap:${timestamp}:reflexive:${index}`,
      timestamp,
      gameId: state.id,
      source: 'oracle_ir',
      classification: 'unsupported',
      reasonCode: REFLEXIVE_WHEN_YOU_DO_NOT_QUEUED,
      message: `Reflexive "when you do" follow-up was not put on the stack: ${raw}`,
      stepKind: String(step?.kind || 'schedule_delayed_trigger'),
      raw,
      ...(params.controller ? { controllerId: params.controller } : {}),
      ...(sourceId ? { sourceId } : {}),
      ...(sourceName ? { sourceName } : {}),
      ...(turnNumber !== undefined ? { turnNumber } : {}),
      ...(state.phase ? { phase: String(state.phase) } : {}),
    } as OracleAutomationGap);
  });
  if (added.length === 0) return;
  state.oracleAutomationGaps = [...existing, ...added].slice(-MAX_GAPS);
}
