/**
 * socket/game-actions-handlers/castSpellTargetCompoundTypeAlternatives.ts
 *
 * Cast-target fallback for "target <A> or <B>" where at least one side is a multi-word type
 * phrase (CR 115.1, 601.2c): "target artifact creature or black creature" is one target that
 * is either an artifact creature or a black creature, not "target artifact" and not a list of
 * the types artifact and creature. Single-word pairs ("target Spacecraft or Planet") are
 * handled by castSpellTargetAlternativeTypes.ts.
 *
 * Public entry symbol: parseCompoundTypeAlternative. Matching uses `castTargetTypeEntryAny`
 * (any one entry, each entry all-words), checked in permanentMatchesCastTargetPatternExtras.
 */

export interface CompoundTypeAlternativeReqs {
  needsTargets: true;
  targetTypes: string[];
  minTargets: 1;
  maxTargets: 1;
  targetDescription: string;
  castTargetTypeEntryAny: string[];
  castTargetTypeEntry?: undefined;
  targetControllerConstraint?: 'you' | 'opponent';
}

const CORE_TYPES = new Set(['creature', 'permanent', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle']);
// Words permanentMatchesTargetTypeEntry understands before a type noun.
const QUALIFIER_RE = /^(?:non-?[a-z]+|white|blue|black|red|green|colorless|monocolored|multicolored|basic|legendary|snow|token|artifact|creature|enchantment|land|planeswalker|battle)$/;
const CONTROLLER_RE = / (you control|you don't control|you do not control|an opponent controls|your opponents control)$/;
const CLAUSE_END_RE = /[.,;:()"\u201c\u201d]| (?:to|and|with|from|until|then|gets?|gains?|deals?|can't|loses?|has|have|becomes?|that|if|unless|on|in|at|for|into|onto|of|where|this)\b/;
const DETERMINER_BEFORE_RE = /\b(?:the|a|an|new|that|this|its|their|same|different|original|those|no|each|whose|single|another|other|one|two|three|x|\d+|up to)\s+$/;

function typeSide(words: string[]): string | null {
  if (words.length === 0 || words.length > 3) return null;
  const head = words[words.length - 1];
  if (!CORE_TYPES.has(head)) return null;
  if (!words.slice(0, -1).every((word) => QUALIFIER_RE.test(word))) return null;
  return words.join(' ');
}

/** Requirements for the first "target <phrase> or <phrase>" with a multi-word side, or null. */
export function parseCompoundTypeAlternative(lowerText: string): CompoundTypeAlternativeReqs | null {
  for (const m of lowerText.matchAll(/\btarget /g)) {
    const index = m.index ?? 0;
    const before = lowerText.slice(0, index);
    if ((before.match(/\(/g) || []).length > (before.match(/\)/g) || []).length) continue;
    if (DETERMINER_BEFORE_RE.test(before)) continue;
    const tail = lowerText.slice(index + m[0].length);
    const end = tail.search(CLAUSE_END_RE);
    const phrase = (end >= 0 ? tail.slice(0, end) : tail).trim();
    const ctl = phrase.match(CONTROLLER_RE);
    const words = (ctl ? phrase.slice(0, phrase.length - ctl[0].length) : phrase).split(/\s+/).filter(Boolean);
    const or = words.indexOf('or');
    if (or < 1 || words.lastIndexOf('or') !== or) return null;
    const left = typeSide(words.slice(0, or));
    const right = typeSide(words.slice(or + 1));
    if (!left || !right || (!left.includes(' ') && !right.includes(' '))) return null;
    const heads = Array.from(new Set([left, right].map((side) => side.split(' ').pop() as string)));
    const reqs: CompoundTypeAlternativeReqs = {
      needsTargets: true,
      targetTypes: heads,
      minTargets: 1,
      maxTargets: 1,
      targetDescription: phrase,
      castTargetTypeEntryAny: [left, right],
      castTargetTypeEntry: undefined,
    };
    if (ctl) reqs.targetControllerConstraint = ctl[1] === 'you control' ? 'you' : 'opponent';
    return reqs;
  }
  return null;
}
