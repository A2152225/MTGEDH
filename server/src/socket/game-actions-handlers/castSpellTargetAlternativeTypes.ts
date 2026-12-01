/**
 * socket/game-actions-handlers/castSpellTargetAlternativeTypes.ts
 *
 * Cast-target fallback for "target <A> or <B>" phrases the parser leaves without requirements
 * (CR 115.1, 601.2c): subtype pairs ("target Spacecraft or Planet you control"), colour pairs
 * over a shared noun ("target blue or black noncreature permanent") and stack-ability pairs
 * ("target activated or triggered ability"). Without these the cast asked for no target, modal
 * mode filtering kept modes with no legal target, and the spell resolved with nothing chosen.
 *
 * Public entry symbols: parseAlternativeTypeTarget, permanentMatchesAlternativeTypeEntries.
 */
import { permanentMatchesTargetTypeEntry } from "../permanentTargetTypeFilter.js";

export interface AlternativeTypeTargetReqs {
  needsTargets: true;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  castTargetTypeEntryAny?: string[];
  targetControllerConstraint?: 'you' | 'opponent';
}

const CORE_TYPES = new Set(['creature', 'permanent', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle']);
// Qualifiers permanentMatchesTargetTypeEntry understands (colour, token, supertype, non-<word>).
const QUALIFIER_RE = /^(?:non-?[a-z]+|white|blue|black|red|green|colorless|monocolored|multicolored|basic|legendary|snow|token)$/;
const NOT_A_TYPE = new Set([
  'player', 'players', 'opponent', 'opponents', 'spell', 'spells', 'card', 'cards', 'source', 'sources', 'mode', 'modes',
  'ability', 'abilities', 'you', 'your', 'it', 'that', 'this', 'the', 'a', 'an', 'other', 'another', 'or', 'and',
  'tapped', 'untapped', 'attacking', 'blocking',
]);
const CONTROLLER_RE = / (you control|you don't control|you do not control|an opponent controls|your opponents control)$/;
const CLAUSE_END_RE = /[.,;:()"\u201c\u201d]| (?:to|and|with|from|until|then|gets?|gains?|deals?|can't|loses?|has|have|becomes?|that|if|unless|on|in|at|for|into|onto|of|where|this)\b/;
const COUNT_BEFORE_RE = /\b(?:one|two|three|four|five|x|\d+|number of|more) $/;
const DETERMINER_BEFORE_RE = /\b(?:the|a|an|new|that|this|its|their|same|different|original|those|no|each|whose|single|another|other)\s+$/;

function insideParenthesesOrQuotes(text: string, index: number): boolean {
  const before = text.slice(0, index);
  if ((before.match(/\(/g) || []).length > (before.match(/\)/g) || []).length) return true;
  return ((before.match(/["\u201c\u201d]/g) || []).length % 2) === 1;
}

function singularType(word: string): string {
  return word.endsWith('s') && CORE_TYPES.has(word.slice(0, -1)) ? word.slice(0, -1) : word;
}

function withController(reqs: AlternativeTypeTargetReqs, controller: string): AlternativeTypeTargetReqs {
  if (controller === 'you control') return { ...reqs, targetControllerConstraint: 'you' };
  if (controller) return { ...reqs, targetControllerConstraint: 'opponent' };
  return reqs;
}

/** Requirements for the first real "target A or B ..." phrase of lower-cased oracle text, or null. */
export function parseAlternativeTypeTarget(lowerText: string): AlternativeTypeTargetReqs | null {
  for (const m of lowerText.matchAll(/\btarget /g)) {
    const index = m.index ?? 0;
    if (insideParenthesesOrQuotes(lowerText, index)) continue;
    const before = lowerText.slice(0, index);
    if (DETERMINER_BEFORE_RE.test(before)) continue;
    if (COUNT_BEFORE_RE.test(before)) return null;
    const tail = lowerText.slice(index + m[0].length);
    const end = tail.search(CLAUSE_END_RE);
    const phrase = (end >= 0 ? tail.slice(0, end) : tail).trim();
    const ctl = phrase.match(CONTROLLER_RE);
    const controller = ctl ? ctl[1] : '';
    const words = (ctl ? phrase.slice(0, phrase.length - ctl[0].length) : phrase).split(/\s+/).filter(Boolean);
    if (words.length < 3 || words[1] !== 'or' || words.lastIndexOf('or') !== 1) return null;
    const left = words[0];
    const right = words.slice(2);
    const head = right[right.length - 1];
    const base = { needsTargets: true as const, minTargets: 1, maxTargets: 1, targetDescription: phrase };
    // "target activated or triggered ability": a stack ability, same shape the parser gives one kind.
    if (head === 'ability' && right.length === 2 && /^(?:activated|triggered)$/.test(left) && /^(?:activated|triggered)$/.test(right[0])) {
      return withController({ ...base, targetTypes: ['ability'] }, controller);
    }
    if (NOT_A_TYPE.has(left) || NOT_A_TYPE.has(head)) return null;
    if (right.length === 1) {
      // "target spacecraft or planet": two type-line words, either one qualifies.
      if (QUALIFIER_RE.test(left) || QUALIFIER_RE.test(head)) return null;
      const a = singularType(left);
      const b = singularType(head);
      if (CORE_TYPES.has(a) && CORE_TYPES.has(b)) return withController({ ...base, targetTypes: [a, b] }, controller);
      return withController({ ...base, targetTypes: ['permanent'], castTargetTypeEntryAny: [a, b] }, controller);
    }
    // "target blue or black noncreature permanent": each qualifier applies to the shared noun phrase.
    if (right.length > 4 || !QUALIFIER_RE.test(left) || !right.slice(0, -1).every((word) => QUALIFIER_RE.test(word))) return null;
    if (QUALIFIER_RE.test(head)) return null;
    const noun = singularType(head);
    const shared = [...right.slice(1, -1), noun].join(' ');
    return withController({
      ...base,
      targetTypes: [CORE_TYPES.has(noun) ? noun : 'permanent'],
      castTargetTypeEntryAny: [`${left} ${shared}`, `${right[0]} ${shared}`],
    }, controller);
  }
  return null;
}

/** Any-of entry check for `castTargetTypeEntryAny`; true when the reqs carry none. */
export function permanentMatchesAlternativeTypeEntries(permanent: unknown, entries: unknown): boolean {
  if (!Array.isArray(entries) || entries.length === 0) return true;
  return entries.some((entry) => permanentMatchesTargetTypeEntry(permanent, entry));
}
