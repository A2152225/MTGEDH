// Origin: oracleIRDamagePrevention.ts
// Cluster: fog source restrictions ("by creatures with power 3 or less").
// Public entry: damageSourceMatchesLimit.

export function damageSourceMatchesLimit(effect: { controllerId?: string; sourceLimit?: any }, source: any): boolean {
  const limit = effect?.sourceLimit;
  if (!limit) return true;
  if (!source) return false;
  const typeLine = String(source?.type_line || source?.card?.type_line || '').toLowerCase();
  if (limit.creature && !/\bcreature\b/.test(typeLine)) return false;
  const controller = String(source?.controller || source?.controllerId || '').trim();
  const owner = String(effect?.controllerId || '').trim();
  if (limit.controller === 'you' && (!owner || controller !== owner)) return false;
  if (limit.controller === 'opponent' && (!controller || controller === owner)) return false;
  if (limit.attacking && !source?.attacking && !source?.attackingPlayer) return false;
  if (typeof limit.powerAtMost === 'number') {
    const power = readPower(source);
    if (power === null || power > limit.powerAtMost) return false;
  }
  if (limit.missingKeyword && hasKeyword(source, String(limit.missingKeyword))) return false;
  const excluded = Array.isArray(limit.excludeTypes) ? limit.excludeTypes : [];
  if (excluded.some((word: string) => new RegExp(`\\b${String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(typeLine))) {
    return false;
  }
  if (limit.noPlusOnePlusOneCounters && Number(source?.counters?.['+1/+1'] || 0) > 0) return false;
  return true;
}

function readPower(source: any): number | null {
  for (const value of [source?.effectivePower, source?.power, source?.card?.power]) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function hasKeyword(source: any, word: string): boolean {
  const needle = word.toLowerCase();
  for (const list of [source?.keywords, source?.card?.keywords]) {
    if (Array.isArray(list) && list.some((entry) => String(entry || '').toLowerCase() === needle)) return true;
    if (typeof list === 'string' && list.toLowerCase().includes(needle)) return true;
  }
  return false;
}
