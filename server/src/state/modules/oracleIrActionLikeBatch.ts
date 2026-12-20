/**
 * Origin parent: oracleIrServerActionLikeResidualPrompts.ts
 * Cluster: APNAP batch state for each-player may-put-from-hand and
 *   each-opponent may-sacrifice residual prompts.
 * Public: createActionLikeBatch, recordActionLikeBatchChoice,
 *   actionLikeBatchComplete, combinedActionLikeBatchIds, clearActionLikeBatch
 */

export type ActionLikeBatch = {
  id: string;
  expectedPlayerIds: string[];
  choices: Record<string, string[]>;
  resumeStepsJson?: string;
  choiceStepJson?: string;
  controllerId?: string;
  sourceId?: string;
  sourceName?: string;
};

function batchesOf(state: any): Record<string, ActionLikeBatch> {
  if (!state.oracleIrActionLikeBatches || typeof state.oracleIrActionLikeBatches !== 'object') {
    state.oracleIrActionLikeBatches = {};
  }
  return state.oracleIrActionLikeBatches as Record<string, ActionLikeBatch>;
}

export function createActionLikeBatch(state: any, batch: ActionLikeBatch): void {
  batchesOf(state)[batch.id] = {
    ...batch,
    expectedPlayerIds: [...batch.expectedPlayerIds],
    choices: { ...batch.choices },
  };
}

export function getActionLikeBatch(state: any, batchId: string): ActionLikeBatch | undefined {
  return batchesOf(state)[String(batchId || '').trim()];
}

export function recordActionLikeBatchChoice(
  state: any,
  batchId: string,
  playerId: string,
  chosenIds: readonly string[],
): ActionLikeBatch | undefined {
  const batch = getActionLikeBatch(state, batchId);
  if (!batch) return undefined;
  const pid = String(playerId || '').trim();
  if (!pid) return batch;
  batch.choices[pid] = chosenIds.map((id) => String(id || '').trim()).filter(Boolean);
  return batch;
}

export function actionLikeBatchComplete(batch: ActionLikeBatch | undefined): boolean {
  if (!batch) return false;
  return batch.expectedPlayerIds.every((playerId) => Object.prototype.hasOwnProperty.call(batch.choices, playerId));
}

export function combinedActionLikeBatchIds(batch: ActionLikeBatch | undefined): string[] {
  if (!batch) return [];
  const ids: string[] = [];
  for (const playerId of batch.expectedPlayerIds) {
    for (const id of batch.choices[playerId] || []) {
      if (id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

export function clearActionLikeBatch(state: any, batchId: string): void {
  const batches = batchesOf(state);
  delete batches[String(batchId || '').trim()];
  if (Object.keys(batches).length === 0) delete state.oracleIrActionLikeBatches;
}
