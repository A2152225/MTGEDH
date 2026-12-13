// server/src/state/modules/stackResolveAbilityDirectMutationPersistence.ts
// Origin parent: stackResolveAbilityMidHandlersUtils.ts. Cluster: outlast / monstrosity / adapt resolve by writing
//   counters and flags straight onto the source permanent, with no event, so a reload lost the counters and the
//   "monstrous" flag (and anything else the handler stamped).
// Public entry symbols: persistingDirectAbilityMutations, persistingImmediateBattlefieldAction.
//
// Same diff the Oracle IR pass uses (effectProgramReplayMutationPersistence.ts, battlefieldPermanentReplayPersistence.ts):
// snapshot counters and permanent patch fields before the handler, save what changed after it. The events are tagged as
// engine mutations so they do not close an open prompt, and nothing is saved while replaying.

import type { GameContext } from '../context.js';
import { collectDepartureReplayMutations } from '../../../../rules-engine/src/oracleIRReplayBattlefieldDepartures.js';
import { snapshotZonesBeforeStep } from '../../../../rules-engine/src/oracleIRReplayZoneDepartures.js';
import { persistCounterDiffsFromOracleIR, persistOracleIrReplayMutationsFromExecution } from '../effects/effectProgramReplayMutationPersistence.js';
import {
  persistBattlefieldPermanentPatchesFromOracleIR,
  snapshotBattlefieldPermanentReplayPatches,
} from '../effects/battlefieldPermanentReplayPersistence.js';

function snapshotCounters(state: any): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const perm of state?.battlefield || []) {
    const id = String(perm?.id || '').trim();
    if (id) out.set(id, { ...((perm?.counters || {}) as Record<string, number>) });
  }
  return out;
}

export function persistingDirectAbilityMutations(ctx: GameContext, item: any, run: () => void): void {
  if ((ctx as any).isReplaying) {
    run();
    return;
  }
  const state = (ctx as any).state;
  const countersBefore = snapshotCounters(state);
  const patchesBefore = snapshotBattlefieldPermanentReplayPatches(state);
  run();
  const bridge = { sourceId: String(item?.source || ''), sourceName: String(item?.sourceName || '') };
  persistCounterDiffsFromOracleIR(ctx, countersBefore, state, bridge);
  persistBattlefieldPermanentPatchesFromOracleIR(ctx, patchesBefore, state, bridge);
}

/**
 * Target-selection steps with an immediate `action` (destroy an artifact or enchantment, destroy a creature or
 * planeswalker, sacrifice the chosen permanents, exile and put onto the battlefield, ...) change the board directly
 * and saved nothing, so a reload undid them. Same net the IR main loop uses: zone snapshot before, committed
 * departures and arrivals saved after.
 */
export async function persistingImmediateBattlefieldAction(
  game: any,
  gameId: string,
  step: any,
  run: () => Promise<boolean>,
): Promise<boolean> {
  const ctx = ((game as any).ctx || game) as GameContext;
  if ((ctx as any).isReplaying) return run();
  const state = (ctx as any).state;
  const zonesBefore = snapshotZonesBeforeStep(state);
  const before = { ...state, battlefield: [...(state?.battlefield || [])] };
  const handled = await run();
  if (!handled) return handled;
  const action = String(step?.action || '');
  const kind = action.startsWith('destroy') ? 'destroy' : action.startsWith('sacrifice') ? 'sacrifice' : 'move';
  const replayMutations = collectDepartureReplayMutations({ kind } as any, before, state, zonesBefore);
  if (replayMutations.length === 0) return handled;
  if (!(ctx as any).gameId) (ctx as any).gameId = gameId;
  persistOracleIrReplayMutationsFromExecution(ctx, { replayMutations } as any, {
    sourceId: String(step?.sourceId || ''),
    sourceName: String(step?.sourceName || ''),
  });
  return handled;
}