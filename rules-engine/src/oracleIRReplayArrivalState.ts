/**
 * Replay payload for the state a new permanent entered the battlefield with.
 * Origin: oracleIRReplayZoneDepartures.ts (arrival net) and oracleIRReplayMutations.ts (buildMoveZoneReplayMutations).
 * Public entry symbols: arrivalPermanentState.
 *
 * An effectProgramZoneMove to the battlefield rebuilds a permanent from the card alone. Entered-tapped lands, a manifested
 * (face-down 2/2) card and printed-stat overrides came back untapped, face-up or unset after a reload. The fields are saved
 * as `arrivalPermanent` and applied by applyEventEffectProgramZoneEvents.ts.
 */

/** Fields a permanent can enter with that the zone-move replay would not rebuild from the card alone. */
const ARRIVAL_PERMANENT_FIELDS = [
  'tapped', 'faceDown', 'isFaceDown', 'manifested', 'cloaked', 'faceUpCard',
  'basePower', 'baseToughness', 'power', 'toughness', 'grantedAbilities', 'attachedTo',
] as const;

/**
 * Entered-tapped, face-down (manifest, cloak, morph) and printed-stat state of a permanent that just arrived. A face-down
 * permanent's own card object (the nameless 2/2 stub) replaces the face-up card the library held.
 */
export function arrivalPermanentState(perm: any): { arrivalPermanent?: Record<string, unknown> } {
  const state: Record<string, unknown> = {};
  try {
    for (const field of ARRIVAL_PERMANENT_FIELDS) {
      const value = perm?.[field];
      if (value === undefined || value === null || value === false || typeof value === 'function') continue;
      state[field] = JSON.parse(JSON.stringify(value));
    }
    if ((perm?.faceDown || perm?.isFaceDown) && perm?.card && typeof perm.card === 'object') {
      state.card = JSON.parse(JSON.stringify(perm.card));
    }
  } catch {
    return {};
  }
  return Object.keys(state).length > 0 ? { arrivalPermanent: state } : {};
}
