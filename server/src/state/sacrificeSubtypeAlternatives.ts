/**
 * server/src/state/sacrificeSubtypeAlternatives.ts
 * "Sacrifice (a|an|another) <creature type> or (a|an) <creature type>" activation costs
 * (Orc General: "Sacrifice another Orc or Goblin"). The alternatives travel through the existing
 * sacrificeSubtype string as "orc or goblin"; permanentMatchesSacrificeSubtype accepts either.
 * Public: sacrificeSubtypeAlternativesFromCost, splitSacrificeSubtypeAlternatives, pluralizeSacrificeSubtypeAlternatives.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';

const ALTERNATIVES_RE = /\bsacrifice\s+(?:a|an|another)\s+([a-z][a-z'-]*)\s+or\s+(?:an?\s+)?([a-z][a-z'-]*)\s*(?=,|$)/i;

export function sacrificeSubtypeAlternativesFromCost(cost: unknown, sacrificeType: unknown, current: any): any {
  if (String(sacrificeType || '') !== 'creature') return current;
  const match = ALTERNATIVES_RE.exec(String(cost || '').trim());
  if (!match) return current;
  const first = normalizeCreatureTypeWord(match[1]);
  const second = normalizeCreatureTypeWord(match[2]);
  return first && second ? first.toLowerCase() + ' or ' + second.toLowerCase() : current;
}

export function splitSacrificeSubtypeAlternatives(subtype: string): string[] | null {
  const parts = String(subtype || '').split(/\s+or\s+/i).map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 && parts.every((p) => Boolean(normalizeCreatureTypeWord(p))) ? parts : null;
}

export function pluralizeSacrificeSubtypeAlternatives(label: string): string {
  const parts = splitSacrificeSubtypeAlternatives(label);
  return parts ? parts.map((p) => p + 's').join(' or ') : label + 's';
}
