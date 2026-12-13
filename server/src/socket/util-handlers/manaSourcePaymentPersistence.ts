// server/src/socket/util-handlers/manaSourcePaymentPersistence.ts
// Origin parent: genericManaPaymentFromSources.ts (payManaCostWithAvailableSources / refundGenericManaPayment).
// Cluster: saving the lands tapped (and mana sources sacrificed) when a cost is paid from available sources.
// Public entry symbols: persistManaSourcePaymentChange.
//
// Paying "unless pays {2}", cumulative upkeep, attack costs, ward-like costs and the rest tap lands directly on the
// battlefield. A reload replays events only, so without this event those lands came back untapped. The save lives in the
// payment helper itself so every caller (about fifteen of them) is covered; replay applies it in
// applyEventPermanentKeywordEvents.ts (manaSourcePaymentTap). appendEvent is a no-op while a game is replaying.
import { games } from "../socket.js";
import { appendEvent } from "../../db/index.js";
import { debugWarn } from "../../utils/debug.js";

export type ManaSourcePaymentChange = {
  readonly tapped?: readonly string[];
  readonly untapped?: readonly string[];
  readonly sacrificed?: readonly string[];
};

function findGameForState(gameState: any): { id: string; game: any } | null {
  if (!gameState) return null;
  for (const [id, game] of games as Map<string, any>) {
    if (game?.state === gameState) return { id: String(id), game };
  }
  return null;
}

export function persistManaSourcePaymentChange(gameState: any, playerId: string, change: ManaSourcePaymentChange): void {
  const tapped = (change.tapped || []).map(String).filter(Boolean);
  const untapped = (change.untapped || []).map(String).filter(Boolean);
  const sacrificed = (change.sacrificed || []).map(String).filter(Boolean);
  if (tapped.length + untapped.length + sacrificed.length === 0) return;
  const found = findGameForState(gameState);
  if (!found) return;
  try {
    appendEvent(found.id, Number(found.game?.seq ?? 0), 'manaSourcePaymentTap', {
      playerId,
      ...(tapped.length > 0 ? { tappedPermanentIds: tapped } : {}),
      ...(untapped.length > 0 ? { untappedPermanentIds: untapped } : {}),
      ...(sacrificed.length > 0 ? { sacrificedPermanentIds: sacrificed } : {}),
    });
  } catch (err) {
    debugWarn(1, '[manaSourcePayment] appendEvent(manaSourcePaymentTap) failed:', err);
  }
}
