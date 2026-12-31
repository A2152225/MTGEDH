/**
 * Outcome sweep: counterspells whose target is a list of spell types
 * ("counter target enchantment, instant, or sorcery spell"). Any one listed type is a legal target,
 * so the list is reduced to one member for the existing stack seeder. Other effects are unchanged.
 */
import { normalizeCreatureTypeWord } from '../../../shared/src/creatureTypes.js';

const QUALIFIERS = new Set([
  'white', 'blue', 'black', 'red', 'green', 'colorless', 'multicolored', 'monocolored',
  'creature', 'noncreature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker', 'battle',
  'permanent', 'nonpermanent', 'nonland', 'legendary', 'historic', 'aura', 'kindred', 'tribal',
]);

const COUNTER_TARGET_RE = /\b(counters?\s+(?:up\s+to\s+\w+\s+|any\s+number\s+of\s+|another\s+|(?:two|three|four|five|x)\s+)?target\s+)([a-z][a-z'/,\s-]*?)\s+(spells?)\b/g;
const EXISTING_PHRASE_RE = /^target\s+((?:[a-z'\/-]+\s+){0,6}?)(spells?)$/;

function knownQualifier(word: string): boolean {
  if (QUALIFIERS.has(word) || normalizeCreatureTypeWord(word)) return true;
  if (word.startsWith('non')) {
    const rest = word.slice(3).replace(/^-/, '');
    return QUALIFIERS.has(rest) || Boolean(normalizeCreatureTypeWord(rest));
  }
  return false;
}

/** Rewrites only comma-separated (or and/or) counterspell target lists that the simple parser does not recognize. */
export function normalizeCounterspellTargetLists(sentence: string): string {
  return sentence.replace(COUNTER_TARGET_RE, (whole, prefix: string, phrase: string, noun: string) => {
    if (!phrase.includes(',') && !/\band\/or\b/.test(phrase)) return whole;
    if (EXISTING_PHRASE_RE.test('target ' + phrase + ' ' + noun)) {
      // Preserve phrases the original parser already handles.
      const words = phrase.split(/\s+/);
      if (!words.includes('and')) return whole;
    }
    const parts = phrase.split(/\s*,\s*(?:(?:or|and\/or)\s+)?|\s+(?:or|and\/or)\s+/).map((part) => part.trim().replace(/\s+/g, ' '));
    if (parts.length < 2) return whole;
    if (!parts.every((part) => part && part.split(' ').length <= 3 && part.split(' ').every(knownQualifier))) return whole;

    const has = (part: string, type: string) => part.split(' ').includes(type);
    const usable = parts.filter((part) => !has(part, 'battle'));
    const chosen = parts.find((part) => part === 'creature')
      ?? parts.find((part) => part === 'sorcery')
      ?? parts.find((part) => has(part, 'creature'))
      ?? parts.find((part) => has(part, 'sorcery'))
      ?? usable[0]
      ?? parts[0];
    return prefix + chosen + ' ' + noun;
  });
}
