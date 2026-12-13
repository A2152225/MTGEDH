/**
 * socket/interaction-handlers/activationCostRefundPersist.ts
 *
 * Live side of state/modules/activationCostRefund.ts: put the paid activation costs back and persist the rewind as a
 * playerInitiatedStepCancel event (with activationCostRefund) so replay ends in the same state.
 * Public entry symbols: refundActivationCostAndPersist.
 */
import { appendEvent } from "../../db/index.js";
import { applyActivationCostRefund, type ActivationCostRefundRecord } from "../../state/modules/activationCostRefund.js";

export function refundActivationCostAndPersist(game: any, gameId: string, record: ActivationCostRefundRecord | null | undefined, stepId?: string): boolean {
  if (!record || typeof record !== 'object') return false;
  const changed = applyActivationCostRefund(game?.state, record);
  try {
    appendEvent(gameId, (game as any)?.seq ?? 0, 'playerInitiatedStepCancel', {
      playerId: String(record.playerId || ''),
      ...(stepId ? { stepId: String(stepId), cancelledStepIds: [String(stepId)] } : { cancelledStepIds: [] }),
      activationCostRefund: JSON.parse(JSON.stringify(record)),
    });
  } catch {
    // ignore persistence failures
  }
  if (typeof game?.bumpSeq === 'function') game.bumpSeq();
  return changed;
}
