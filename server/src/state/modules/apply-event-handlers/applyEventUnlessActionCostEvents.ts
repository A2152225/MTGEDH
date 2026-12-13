/**
 * server/src/state/modules/apply-event-handlers/applyEventUnlessActionCostEvents.ts
 *
 * Replay of 'unlessActionCostResolve' ("sacrifice it unless you <action cost>"): clears the replayed
 * pay-vs-sacrifice / pick prompt for the source, then pays with the persisted ids or sacrifices the source.
 * Public entry: applyUnlessActionCostEvents(ctx, e) -> true when it handled the event.
 */

import type { GameContext } from "../../context";
import type { GameEvent } from "../../types";
import type { UnlessActionCost } from "../../../../../rules-engine/src/oracleIRExecutorUnlessActionCost.js";
import { debugWarn } from "../../../utils/debug.js";
import { clearReplayQueuedSteps, clearReplayQueuedStepById } from "../applyEventReplayZoneCommanderManaHelpers.js";
import { resolveUnlessActionCostOutcome } from "../unlessActionCostPayment.js";

export function applyUnlessActionCostEvents(ctx: GameContext, e: GameEvent): boolean {
  switch (e.type) {
    case "unlessActionCostResolve": {
      try {
        const replayGameId = String((ctx as any).gameId || '').trim();
        const permanentId = String((e as any).permanentId || '').trim();
        clearReplayQueuedStepById(replayGameId, String((e as any).resolvedStepId || '').trim());
        clearReplayQueuedSteps(replayGameId, (step: any) =>
          (step?.unlessActionCostChoice === true || step?.unlessActionCostSelection === true)
          && String(step?.permanentId || '').trim() === permanentId);
        const cost = (e as any).cost as UnlessActionCost | undefined;
        if (cost && typeof cost === 'object') {
          resolveUnlessActionCostOutcome(ctx, {
            playerId: String((e as any).playerId || ''),
            permanentId,
            cost,
            paid: (e as any).paid === true,
            ids: Array.isArray((e as any).ids) ? (e as any).ids.map((id: unknown) => String(id)) : [],
            declineStepsJson: typeof (e as any).declineStepsJson === 'string' ? (e as any).declineStepsJson : undefined,
            sourceName: typeof (e as any).sourceName === 'string' ? (e as any).sourceName : undefined,
          });
        }
        ctx.bumpSeq();
      } catch (err) {
        debugWarn(1, 'applyEvent(unlessActionCostResolve): failed', err);
      }
      return true;
    }
    default:
      return false;
  }
}
