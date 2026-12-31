// Detects optional clauses already owned by an interactive resolution prompt.
// The post-resolve legacy scanner must not ask for those clauses a second time.
function normalize(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/[.]+$/, '');
}

function parseSteps(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function containsClause(steps: any[], raw: string): boolean {
  return steps.some((step: any) => {
    if (!step || typeof step !== 'object') return false;
    if (normalize(step.raw) === raw) return true;
    return [step.steps, step.thenSteps, step.elseSteps].some(
      (nested) => Array.isArray(nested) && containsClause(nested, raw),
    );
  });
}

export function isOptionalClauseOwnedByPendingResolution(
  game: any,
  queueSteps: readonly any[],
  stackItemId: string,
  controller: string,
  cardName: string,
  rawText: unknown,
): boolean {
  const raw = normalize(rawText);
  if (!raw) return false;
  const state = game?.state;
  const batches = Object.values(state?.oracleIrSweepChoiceBatches || {}) as any[];
  if (batches.some((batch: any) => batch
    && String(batch.sourceName || '').trim().toLowerCase() === cardName.trim().toLowerCase()
    && String(batch.controller || '') === controller
    && Array.isArray(batch.answeredGapRaws)
    && batch.answeredGapRaws.some((answered: any) => normalize(answered) === raw))) return true;

  if (!stackItemId) return false;
  const belongs = (sourceId: unknown, owner: unknown): boolean =>
    String(sourceId || '') === stackItemId && String(owner || '') === controller;

  for (const queued of queueSteps) {
    const status = String(queued?.status || '').toLowerCase();
    if (!queued || ['completed', 'cancelled', 'timed_out'].includes(status)) continue;
    if (!belongs(queued.oracleIrSourceId || queued.sourceId, queued.oracleIrControllerId || controller)) continue;
    const owned = [
      ...parseSteps(queued.oracleIrResumeStepsJson),
      ...parseSteps(queued.oracleIrChoiceStepJson),
    ];
    if (containsClause(owned, raw)) return true;
  }
  return belongs(state?.oracleIrPendingResumeSourceId, state?.oracleIrPendingResumeControllerId)
    && containsClause(parseSteps(state?.oracleIrPendingResumeStepsJson), raw);
}
