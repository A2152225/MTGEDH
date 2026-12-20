/**
 * Origin parent: socket/resolutionDiscardResponseCoreHandlers.ts
 * Cluster: carry "discarded this way" cards and per-player counts across
 *   sequential each-player discard prompts (Mind Bomb).
 * Public: carryOracleIrDiscardThisWayOntoPendingPrompts
 */

import { ResolutionQueueManager, ResolutionStepType } from '../resolution/index.js';

function readCards(step: any): any[] {
  try {
    const parsed = JSON.parse(String(step?.oracleIrLastMovedCardsJson || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readCounts(step: any): Record<string, number> {
  try {
    const parsed = JSON.parse(String(step?.oracleIrLastMovedCountByPlayerJson || '{}'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const counts: Record<string, number> = {};
    for (const [playerId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const amount = Number(value);
      if (!playerId.trim() || !Number.isFinite(amount)) continue;
      counts[playerId] = Math.max(0, amount);
    }
    return counts;
  } catch {
    return {};
  }
}

export function carryOracleIrDiscardThisWayOntoPendingPrompts(
  gameId: string,
  answeredStep: any,
  playerId: string,
  movedCards: readonly any[],
): void {
  const sourceId = String(answeredStep?.sourceId || answeredStep?.oracleIrSourceId || '').trim();
  const sourceName = String(answeredStep?.sourceName || answeredStep?.oracleIrSourceName || '').trim();
  const priorCards = readCards(answeredStep);
  const seen = new Set(priorCards.map((card) => String(card?.id || '').trim()).filter(Boolean));
  const mergedCards = [...priorCards];
  for (const card of movedCards) {
    const id = String(card?.id || '').trim();
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    mergedCards.push({
      ...card,
      owner: String(card?.owner || playerId),
      playerId,
      discardedBy: playerId,
    });
  }
  const counts = readCounts(answeredStep);
  counts[playerId] = Math.max(0, Number(counts[playerId] || 0) + movedCards.length);
  const cardsJson = JSON.stringify(mergedCards);
  const countsJson = JSON.stringify(counts);
  answeredStep.oracleIrLastMovedCardsJson = cardsJson;
  answeredStep.oracleIrLastMovedCountByPlayerJson = countsJson;

  for (const queued of ResolutionQueueManager.getQueue(gameId).steps as any[]) {
    if (!queued || queued.status === 'completed') continue;
    if (queued.type !== ResolutionStepType.DISCARD_SELECTION) continue;
    const queuedSource = String(queued.sourceId || queued.oracleIrSourceId || '').trim();
    const queuedName = String(queued.sourceName || queued.oracleIrSourceName || '').trim();
    if (sourceId && queuedSource && queuedSource !== sourceId) continue;
    if (!sourceId && sourceName && queuedName && queuedName !== sourceName) continue;
    queued.oracleIrLastMovedCardsJson = cardsJson;
    queued.oracleIrLastMovedCountByPlayerJson = countsJson;
  }
}
