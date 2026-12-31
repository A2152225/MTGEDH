/**
 * Outcome sweep stack-target parsing (pure text helpers): which "target spell(s)" / "target
 * ability(ies)" phrases a card's oracle text has, and the qualifiers that decide what to seed (controller,
 * plural, activated vs triggered, ability source type). sweepStackSeeding.ts turns these into stack items.
 */

import { normalizeCounterspellTargetLists } from './sweepCounterspellLists.js';

export const SWEEP_STACK_PREFIX = 'sweep_stack_';

export function isSeededStackItem(item: any): boolean {
  return String(item?.id ?? '').startsWith(SWEEP_STACK_PREFIX);
}

export type StackTargetControl = 'you' | 'opponent' | 'any';
export type StackTargetSpec = {
  kind: 'spell' | 'ability';
  /** Qualifier words between "target" and "spell" / "ability" ("noncreature", "activated", "or", ...). */
  words: string[];
  plural: boolean;
  control: StackTargetControl;
  abilityKinds: Array<'activated' | 'triggered'>;
  /** Permanent type of an ability's source ("from an artifact source"). */
  sourceType?: string;
  /** Everything after the matched word to the end of its sentence. */
  tail: string;
};

/** Words that mean "target ... spell" is not a stack target ("target creature's abilities", "can't cast spells"). */
const NOT_STACK_QUALIFIER = new Set(['of', 'you', 'your', 'control', 'controls', 'that', 'gets', 'get', 'gain', 'gains', 'loses', 'lose',
  'with', 'from', 'to', 'until', 'it', 'its', 'the', 'this', 'each', 'all', 'can', 'cant', "can't", 'cannot', 'have', 'has', 'deals',
  'is', 'are', 'be', 'was', 'if', 'when', 'target', 'and', 'unless', 'than', 'then', 'may', 'cast', 'activate']);
const SPELL_OR_ABILITY_RE = /\btarget\s+((?:[a-z'\/-]+\s+){0,6}?)(spells?|abilit(?:y|ies))\b/g;
const ABILITY_IN_TAIL_RE = /(?:\bor\b|and\/or|,)\s+((?:(?:activated|triggered)(?:,? (?:or|and\/or) )?\s*)*)abilit(?:y|ies)\b/g;
const SOURCE_TYPE_RE = /\bfrom (?:an? )?((?:artifact|creature|enchantment|land|planeswalker)\b)/;

function controlOf(tail: string): StackTargetControl {
  if (/\b(?:an opponent|opponents?|you don't) controls?\b|\bcontrolled by an opponent\b|\byou don't control\b/.test(tail)) return 'opponent';
  if (/\byou control\b/.test(tail)) return 'you';
  return 'any';
}

function kindsOf(words: string): Array<'activated' | 'triggered'> {
  const kinds: Array<'activated' | 'triggered'> = [];
  if (/\bactivated\b/.test(words)) kinds.push('activated');
  if (/\btriggered\b/.test(words)) kinds.push('triggered');
  return kinds.length > 0 ? kinds : ['activated', 'triggered'];
}

/** Every "target ... spell(s)" / "target ... ability(ies)" in the text (reminder text ignored), in reading order. */
export function stackTargetSpecs(text: string): StackTargetSpec[] {
  const specs: StackTargetSpec[] = [];
  const lower = String(text || '').toLowerCase().replace(/\([^)]*\)/g, ' ');
  for (const original of lower.split(/[.\n]/)) {
    const sentence = normalizeCounterspellTargetLists(original);
    SPELL_OR_ABILITY_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SPELL_OR_ABILITY_RE.exec(sentence))) {
      const words = match[1].split(/\s+/).filter(Boolean);
      if (words.some((word) => NOT_STACK_QUALIFIER.has(word) || /'s$/.test(word))) {
        // "target of target spell": rescan from the next character so the inner phrase still matches.
        SPELL_OR_ABILITY_RE.lastIndex = match.index + 1;
        continue;
      }
      const tail = sentence.slice(match.index + match[0].length);
      const lead = sentence.slice(Math.max(0, match.index - 24), match.index);
      const plural = /s$/.test(match[2]) || /\b(?:up to \w+|any number of)\s*$/.test(lead);
      const control = controlOf(tail);
      const sourceType = SOURCE_TYPE_RE.exec(tail)?.[1];
      if (match[2].startsWith('abilit')) {
        specs.push({ kind: 'ability', words, plural, control, abilityKinds: kindsOf(words.join(' ')), sourceType, tail });
        continue;
      }
      specs.push({ kind: 'spell', words, plural, control, abilityKinds: [], tail });
      const extraKinds = new Set<'activated' | 'triggered'>();
      let sawAbility = false;
      ABILITY_IN_TAIL_RE.lastIndex = 0;
      let extra: RegExpExecArray | null;
      while ((extra = ABILITY_IN_TAIL_RE.exec(tail))) {
        sawAbility = true;
        for (const kind of kindsOf(extra[1] || '')) extraKinds.add(kind);
      }
      if (sawAbility) specs.push({ kind: 'ability', words: [], plural, control, abilityKinds: [...extraKinds], sourceType, tail });
    }
  }
  return specs;
}

export function hasStackTarget(text: string): boolean {
  return stackTargetSpecs(text).length > 0;
}

/** Digest of the seeded stack items (ids, controllers, targets, zone of their card): a counter, exile or redirect changes it. */
export function seededStackDigest(state: any): string {
  const stack: any[] = Array.isArray(state?.stack) ? state.stack : [];
  return JSON.stringify(stack.filter(isSeededStackItem).map((item) => [item.id, item.controller, item.targets ?? null, item.card?.zone ?? null]));
}
