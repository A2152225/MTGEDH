/**
 * AM-23 (CR 603.10a, 608.2h): a dying permanent's last-known characteristics.
 * Leaves-the-battlefield triggers "look back in time", so their trigger-time
 * intervening-if checks and resolution read the permanent as it last existed on
 * the battlefield: power/toughness including counters and continuous effects.
 * Stamped on a shallow clone at the zone change; the live object is untouched.
 */
import { getCurrentPowerToughness } from '../currentPowerToughness.js';

export function withDyingLastKnownStats(state: any, perm: any): any {
  if (!perm || typeof perm !== 'object') return perm;
  try {
    const pt = getCurrentPowerToughness(perm, state) as any;
    const power = Number(pt?.power);
    const toughness = Number(pt?.toughness);
    if (!pt || !Number.isFinite(power) || !Number.isFinite(toughness)) return perm;
    return {
      ...perm,
      ...(perm.counters && typeof perm.counters === 'object' ? { counters: { ...perm.counters } } : {}),
      effectivePower: power,
      effectiveToughness: toughness,
    };
  } catch {
    return perm;
  }
}
