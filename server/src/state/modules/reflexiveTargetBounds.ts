/**
 * Target bounds stamped on a reflexive trigger by the action that caused it
 * (effectData.reflexiveTargetBounds, persisted through pushTriggeredAbility):
 * - controllerId: "target ... that player controls"
 * - maxPower: "with power less than or equal to the tapped creature's power",
 *   using the tapped creature's power as it last existed when tapped (LKI).
 */
function readPower(permanent: any): number | null {
  for (const candidate of [permanent?.effectivePower, permanent?.power, permanent?.card?.power]) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const numeric = Number(candidate);
    if (!Number.isFinite(numeric)) continue;
    if (typeof permanent?.effectivePower === 'number') return numeric;
    const counters = (permanent?.counters || {}) as Record<string, unknown>;
    return numeric + Number(counters['+1/+1'] ?? 0) - Number(counters['-1/-1'] ?? 0);
  }
  return null;
}

export function readPermanentPowerForReflexive(permanent: any): number | null {
  return readPower(permanent);
}

export function permanentWithinReflexiveTargetBounds(item: any, permanent: any): boolean {
  const bounds = item?.effectData?.reflexiveTargetBounds;
  if (!bounds || typeof bounds !== 'object') return true;
  const controllerId = String(bounds.controllerId || '').trim();
  if (controllerId && String(permanent?.controller || '') !== controllerId) return false;
  if (typeof bounds.maxPower === 'number' && Number.isFinite(bounds.maxPower)) {
    const power = readPower(permanent);
    if (power === null || power > bounds.maxPower) return false;
  }
  return true;
}
