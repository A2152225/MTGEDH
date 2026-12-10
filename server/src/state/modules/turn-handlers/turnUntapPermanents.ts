// server/src/state/modules/turn-handlers/turnUntapPermanents.ts
// Origin parent: server/src/state/modules/turn.ts
// Cluster moved: untapPermanentsForPlayer (Rule 502.3 battlefield untap
// plus stun-counter / doesn't-untap skips).
// Public entry symbols: untapPermanentsForPlayer.
// Called from nextStep via runTurnStepUntap and from
// performUntapStepTurnAction. Leaf must not import turn.ts or
// turn-handlers/index.ts.

import { qualifiedUntapProhibitionSource } from "../untapQualifierProhibitions.js"; // B35
import type { GameContext } from "../../context.js";
import { isPermanentPreventedFromUntapping } from "../triggered-abilities.js";
import { queueBecomesUntappedTriggers } from "../triggers/tap-untap.js";
import { debug, debugWarn } from "../../../utils/debug.js";
import { expireSourceLinkedPtModifiers } from "../sourceLinkedPtModifiers.js";
import { getUntapStepLimits } from "../untapStepLimits.js";
import { applyUntapStepCaps } from "../untapStepCapChoice.js";
import { opponentStunCountersLocked } from '../batch101LongTailApply.js';
import { applyPhasingAtUntap } from '../combatMechanicsPhasing.js';
import { markLivingMetalForTurn } from '../../../keywordSituation/keywordAbilityGapRules.js';

/** Small helper to prepend ISO timestamp to debug logs */
function ts() {
  return new Date().toISOString();
}

export function untapPermanentsForPlayer(ctx: GameContext, playerId: string) {
  try {
    const battlefield = (ctx as any).state?.battlefield;
    if (!Array.isArray(battlefield)) return;
    // Phasing is simultaneous and happens before anything untaps (CR 702.26a).
    // nextStep replays by re-running this function, so the change is not a second event.
    applyPhasingAtUntap(ctx, playerId);
    markLivingMetalForTurn((ctx as any).state, playerId);

    let untappedCount = 0;
    let stunCountersRemoved = 0;
    let skippedDueToEffects = 0;
    // Winter Orb / Imi Statue caps are read before anything untaps ("as long as ~ is untapped").
    const untapLimits = getUntapStepLimits((ctx as any).state, playerId);
    const cappedCandidates: any[] = [];
    // B48: Storage Matrix reads which permanents were tapped as the untap step began.
    const b48UntapState = { ...((ctx as any).state || {}), untapStepTappedAtStart: new Set(battlefield.filter((p: any) => p?.tapped).map((p: any) => p.id)) };
    const isCapped = (perm: any) => untapLimits.some((l) => l.kind === 'permanent' || new RegExp('\\b' + l.kind + '\\b').test(String(perm?.card?.type_line || perm?.type_line || '').toLowerCase()));

    for (const permanent of battlefield) {
      if (permanent && permanent.controller === playerId && permanent.tapped && !permanent.phasedOut) {
        // Check for "doesn't untap during untap step" flag on the permanent
        const doesntUntap = permanent.doesntUntap || false;
        if (doesntUntap) {
          skippedDueToEffects++;
          continue;
        }

        const b35QualUntap = qualifiedUntapProhibitionSource(battlefield as any[], permanent, b48UntapState); // B35 (B48 state)
        if (b35QualUntap) {
          skippedDueToEffects++;
          continue;
        }

        // Check for static effects that prevent untapping (Intruder Alarm, Claustrophobia, etc.)
        try {
          if (isPermanentPreventedFromUntapping(ctx, permanent, playerId)) {
            skippedDueToEffects++;
            continue;
          }
        } catch (e) {
          // If check fails, allow untapping to prevent game state from getting stuck
          debugWarn(1, `${ts()} [untapPermanentsForPlayer] Failed to check untap prevention for ${permanent.card?.name}:`, e);
        }

        // Check for stun counters (Rule 122.1c)
        // If a tapped permanent with a stun counter would become untapped, instead remove a stun counter
        if (permanent.counters && permanent.counters.stun > 0) {
          try {
            if (opponentStunCountersLocked((ctx as any).state, permanent)) {
              continue;
            }
          } catch {}
          // Remove one stun counter instead of untapping
          permanent.counters.stun -= 1;
          if (permanent.counters.stun === 0) {
            delete permanent.counters.stun;
          }
          stunCountersRemoved++;
          // Permanent stays tapped
          continue;
        }

        // Capped permanents are chosen together after the loop (CR 502.3: the player picks which).
        if (untapLimits.length > 0 && isCapped(permanent)) {
          cappedCandidates.push(permanent);
          continue;
        }

        // Normal untap
        permanent.tapped = false;
        queueBecomesUntappedTriggers(ctx, permanent);
        untappedCount++;
      }
    }

    if (cappedCandidates.length > 0) {
      const capped = applyUntapStepCaps(ctx as any, playerId, cappedCandidates, untapLimits, (perm) => queueBecomesUntappedTriggers(ctx, perm));
      untappedCount += capped.untapped;
      if (!capped.queued) skippedDueToEffects += capped.skipped;
    }

    // Clear any "doesn't untap next turn" flags that were set by spells like Sleep
    for (const permanent of battlefield) {
      if (permanent && permanent.controller === playerId && permanent.doesntUntapNextTurn) {
        delete permanent.doesntUntapNextTurn;
      }
    }

    // "For as long as this artifact remains tapped" pumps end when their source untaps.
    if (untappedCount > 0) expireSourceLinkedPtModifiers((ctx as any).state);

    if (untappedCount > 0 || stunCountersRemoved > 0 || skippedDueToEffects > 0) {
      debug(2, 
        `${ts()} [untapPermanentsForPlayer] Player ${playerId}: untapped ${untappedCount}, stun counters removed ${stunCountersRemoved}, skipped (doesn't untap) ${skippedDueToEffects}`
      );
    }
  } catch (err) {
    debugWarn(1, `${ts()} untapPermanentsForPlayer failed:`, err);
  }
}
