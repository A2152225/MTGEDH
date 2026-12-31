import {
  parseFilteredBattlefieldDescriptor,
  permanentMatchesFilteredBattlefieldDescriptor,
} from '../oracleIRFilteredBattlefieldDescriptors';

const OWN_CREATURE_ONLY = /^(?:creaturetype:)/;

/**
 * Counts battlefield permanents for a strict "for each <descriptor>" P/T scaler.
 * Returns null when the phrase is not a fully understood battlefield descriptor.
 */
export function countFilteredPermanentsForPtScaler(
  state: any,
  controllerId: unknown,
  phrase: string,
  sourceId?: unknown,
  options?: { readonly preserveSimpleCreatureSubtypes?: boolean },
): number | null {
  const match = String(phrase || '').trim().toLowerCase().match(/^for each (.+)$/);
  if (!match) return null;
  let body = match[1].replace(/\.$/, '').trim();
  // "for each counter on ..." counts counters, not permanents.
  if (!body || /\bcounters?\b/.test(body.split(/\s+with(?:out)?\s+/)[0])) return null;
  const parsed = parseFilteredBattlefieldDescriptor('each ' + body);
  if (!parsed) return null;
  const { filtered } = parsed;

  if (options?.preserveSimpleCreatureSubtypes) {
    const simpleCreature = filtered.conditions.length === 0 && filtered.alternatives.every((alt) =>
      alt.length === 1 && OWN_CREATURE_ONLY.test(alt[0])
    );
    if (simpleCreature) return null;
  }

  const controller = String(controllerId || '').trim();
  const source = String(sourceId || '').trim();
  const battlefield = Array.isArray(state?.battlefield) ? state.battlefield : [];
  let count = 0;
  for (const permanent of battlefield) {
    const owner = String(permanent?.controller || permanent?.controllerId || '').trim();
    if (parsed.controllerFilter === 'you' && (!owner || owner !== controller)) continue;
    if (parsed.controllerFilter === 'opponents' && (!owner || owner === controller)) continue;
    if (parsed.excludeSourceId && source && String(permanent?.id || '').trim() === source) continue;
    if (permanentMatchesFilteredBattlefieldDescriptor(permanent, filtered, battlefield, state)) count++;
  }
  return count;
}
