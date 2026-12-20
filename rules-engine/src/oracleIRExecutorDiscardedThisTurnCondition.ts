/**
 * Origin parent: rules-engine/src/oracleIRExecutorConditionalStepSupport.ts
 * Cluster: "you discarded a card this turn" (Typhoid Mary, Fractured).
 * Public: tryEvaluateDiscardedThisTurnCondition
 */

import type { GameState } from '../../shared/src';

export function tryEvaluateDiscardedThisTurnCondition(
  normalizedRaw: string,
  nextState: GameState,
  controllerId: string,
): boolean | undefined {
  if (String(normalizedRaw || '').trim().toLowerCase() !== 'you discarded a card this turn') {
    return undefined;
  }
  const pid = String(controllerId || '').trim();
  const counts = (nextState as any)?.cardsDiscardedThisTurn;
  if (counts && typeof counts === 'object' && pid in counts) {
    const value = counts[pid];
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value > 0;
  }
  const flags = (nextState as any)?.discardedCardThisTurn;
  if (flags && typeof flags === 'object' && pid in flags) {
    return Boolean(flags[pid]);
  }
  return false;
}
