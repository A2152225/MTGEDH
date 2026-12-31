/**
 * Extra phrasings and descriptor words for resolveMassBattlefieldSelector.
 * - normalizeMassSelectorPhrasing: "each Fungus on the battlefield", "creatures that are green and/or white",
 *   "that entered the battlefield under your control this turn", "you control that has a +1/+1 counter on it",
 *   comma lists of creature types ("Frog, Rabbit, Raccoon, or Squirrel").
 * - massSelectorWord: supertypes (snow, basic, legendary negations), non<card type>, commanders, unblocked,
 *   P/T words ("1/1"), noncreature subtypes used as nouns (Saga, Aura, Vehicle, Shrine, Cave, Gate, land types).
 * - numericQualifierPred: "with mana value 3 or less", "with power 4 or greater", "with toughness 2".
 * Public entry: normalizeMassSelectorPhrasing, massSelectorWord, numericQualifierPred, MassSelectorWord.
 */

import { readFilterPower, readFilterToughness } from './oracleIRFilterPowerToughness';
import type { GameState } from '../../shared/src';
import { normalizeCreatureTypeWord } from '../../shared/src/creatureTypes.js';
import { isCommanderPermanent } from './oracleIRExecutorBattlefieldOps';
import { getExecutorTypeLineLower } from './oracleIRExecutorPermanentUtils';

export type MassSelectorWord = {
  pred?: (perm: any) => boolean;
  /** The word names what is selected ("commanders", "Sagas"). */
  noun?: boolean;
  /** Type-line word the permanent must have. */
  typeRequirement?: string;
};

const COLOR = '(?:white|blue|black|red|green)';
const NONCREATURE_SUBTYPES = new Set([
  'saga', 'aura', 'vehicle', 'shrine', 'cave', 'gate', 'desert', 'class', 'case', 'room', 'curse', 'cartouche',
  'food', 'clue', 'treasure', 'blood', 'map', 'powerstone', 'junk', 'incubator', 'fortification', 'attraction',
  'contraption', 'background', 'role', 'rune', 'shard', 'lair', 'locus', 'mine', 'tower', 'sphere',
  'forest', 'island', 'swamp', 'mountain', 'plains',
]);

function numberOf(...values: unknown[]): number | null {
  for (const value of values) {
    if (value === undefined || value === null || value === '') continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function powerOf(perm: any): number | null {
  const live = readFilterPower(perm);
  if (live !== null) return live;
  return numberOf(perm?.effectivePower, perm?.power, perm?.basePower, perm?.card?.power);
}

function toughnessOf(perm: any): number | null {
  const live = readFilterToughness(perm);
  if (live !== null) return live;
  return numberOf(perm?.effectiveToughness, perm?.toughness, perm?.baseToughness, perm?.card?.toughness);
}

function manaValueOf(perm: any): number | null {
  return numberOf(perm?.card?.cmc, perm?.card?.mana_value, perm?.card?.manaValue, perm?.cmc, perm?.manaValue);
}

export function normalizeMassSelectorPhrasing(raw: string): string {
  let text = String(raw || '').replace(/\u2019/g, "'");
  text = text.replace(/\s+on the battlefield(?=\s*(?:$|[.;]))/i, '');
  text = text.replace(/\s+that entered the battlefield under your control this turn\b/i, ' you control that entered this turn');
  text = text.replace(/\s+that entered the battlefield this turn\b/i, ' that entered this turn');
  text = text.replace(/\s+that ha(?:s|ve)\s+(an?)\s+(?=[^\s]+\s+counters?\s+on\s+(?:it|them)\b)/i, ' with $1 ');
  text = text.replace(
    new RegExp('\\b(creatures?|permanents?)\\s+that are\\s+(' + COLOR + '(?:\\s*(?:,|and/or|and|or)\\s*' + COLOR + ')*)\\b', 'i'),
    (_m: string, noun: string, colors: string) => colors.replace(/\s*,\s*/g, ' ') + ' ' + noun,
  );
  text = text.replace(/\b[A-Za-z-]+(?:,\s+[A-Za-z-]+)+,\s+(?:or|and\/or)\s+[A-Za-z-]+\b/g, (match: string) => {
    const words = match.split(/\s*,\s*/).map((word) => word.replace(/^(?:or|and\/or)\s+/i, '').trim());
    return words.every((word) => Boolean(normalizeCreatureTypeWord(word.toLowerCase()))) ? words.join(' or ') : match;
  });
  return text;
}

function typeLineHas(perm: any, word: string): boolean {
  return new RegExp('\\b' + word + '\\b').test(getExecutorTypeLineLower(perm));
}

/** A descriptor word the base resolver does not know, or null. */
export function massSelectorWord(token: string, state: GameState): MassSelectorWord | null {
  const word = String(token || '').toLowerCase();
  const supertype = word.match(/^(non)?(snow|basic|legendary)$/);
  if (supertype && (supertype[1] || supertype[2] !== 'legendary')) {
    const negate = Boolean(supertype[1]);
    return { pred: (perm) => typeLineHas(perm, supertype[2]) !== negate };
  }
  const nonType = word.match(/^non(land|creature|artifact|enchantment|planeswalker|battle)$/);
  if (nonType) return { pred: (perm) => !typeLineHas(perm, nonType[1]) };
  if (word === 'commander' || word === 'commanders') return { noun: true, pred: (perm) => isCommanderPermanent(state, perm) };
  if (word === 'noncommander') return { pred: (perm) => !isCommanderPermanent(state, perm) };
  if (word === 'unblocked') {
    return {
      pred: (perm) => Boolean(perm?.attacking || perm?.isAttacking)
        && !(perm?.blocked || perm?.isBlocked || (Array.isArray(perm?.blockedBy) && perm.blockedBy.length > 0)),
    };
  }
  const pt = word.match(/^(\d+)\/(\d+)$/);
  if (pt) {
    const [power, toughness] = [Number(pt[1]), Number(pt[2])];
    return { pred: (perm) => powerOf(perm) === power && toughnessOf(perm) === toughness };
  }
  for (const singular of [word, word.replace(/es$/, ''), word.replace(/s$/, '')]) {
    if (NONCREATURE_SUBTYPES.has(singular)) return { noun: true, typeRequirement: singular };
  }
  return null;
}

/** "mana value 3 or less" / "power 4 or greater" / "toughness 2" as a predicate, or null. */
export function numericQualifierPred(qualifier: string): ((perm: any) => boolean) | null {
  const match = String(qualifier || '').toLowerCase().trim().match(/^(power|toughness|mana value) (\d+)(?: or (less|greater|more))?$/);
  if (!match) return null;
  const read = match[1] === 'power' ? powerOf : match[1] === 'toughness' ? toughnessOf : manaValueOf;
  const amount = Number(match[2]);
  const mode = match[3];
  return (perm) => {
    const value = read(perm);
    if (value === null) return false;
    if (mode === 'less') return value <= amount;
    if (mode === 'greater' || mode === 'more') return value >= amount;
    return value === amount;
  };
}
