/** Generic counter targets such as "target creature spell" and "target artifact or enchantment spell". */
const TYPE_WORDS = [
  'artifact', 'creature', 'enchantment', 'planeswalker', 'battle', 'land', 'permanent',
  'instant', 'sorcery', 'aura', 'saga', 'equipment', 'vehicle', 'legendary', 'historic', 'basic', 'snow',
];
const COLOR_WORDS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const ADJECTIVES = [...Object.keys(COLOR_WORDS), 'colorless', 'multicolored', 'monocolored'];
const WORD = '(?:' + [...TYPE_WORDS, ...ADJECTIVES].join('|') + ')';
const TERM = '(?:non-?)?' + WORD;
const PHRASE = TERM + '(?:\\s+' + TERM + ')*';
/**
 * Every qualifier word a typed spell target may use, as a regex alternation. Resolution-time
 * legality reads the same list, so a target accepted on cast is still recognized as a stack target.
 */
export const TYPED_SPELL_QUALIFIER_PATTERN = WORD;
const COUNTER_TYPED_SPELL = new RegExp(
  '\\bcounter\\s+(up\\s+to\\s+one\\s+)?target\\s+('
  + PHRASE + '(?:(?:\\s*,\\s*(?:or\\s+)?|\\s+or\\s+|\\s+and\\/or\\s+)' + PHRASE + ')*)'
  + '\\s+spell\\b(?!\\s+or\\s+(?:permanent|ability|planeswalker|creature))'
  + '(?:\\s+(you\\s+control|an\\s+opponent\\s+controls))?',
  'i',
);

function splitAlternatives(phrase: string): string[] {
  return phrase.toLowerCase().split(/\s*,\s*(?:or\s+)?|\s+or\s+|\s+and\/or\s+/).map((p) => p.trim()).filter(Boolean);
}

export function parseTypedCounterSpellTarget(text: string): {
  needsTargets: true;
  targetTypes: string[];
  minTargets: number;
  maxTargets: number;
  targetDescription: string;
  targetControllerConstraint?: 'you' | 'opponent';
} | null {
  const match = COUNTER_TYPED_SPELL.exec(String(text || ''));
  if (!match) return null;
  const firstTarget = String(text || '').search(/\btarget\b/i);
  if (firstTarget >= 0 && firstTarget < match.index) return null;
  const alternatives = splitAlternatives(match[2]);
  // Color-only, noncreature, and instant/sorcery phrases already have established parsing.
  const hasPermanentType = alternatives.some((alt) => alt.split(/\s+/).some((word) => {
    const bare = word.replace(/^non-?/, '');
    return TYPE_WORDS.includes(bare) && bare !== 'instant' && bare !== 'sorcery';
  }));
  if (!hasPermanentType) return null;
  const scope = String(match[3] || '').toLowerCase().replace(/\s+/g, ' ');
  return {
    needsTargets: true,
    targetTypes: alternatives.map((alt) => alt + ' spell'),
    minTargets: match[1] ? 0 : 1,
    maxTargets: 1,
    targetDescription: 'target ' + match[2].toLowerCase().replace(/\s+/g, ' ') + ' spell' + (scope ? ' ' + scope : ''),
    ...(scope === 'you control' ? { targetControllerConstraint: 'you' as const } : {}),
    ...(scope === 'an opponent controls' ? { targetControllerConstraint: 'opponent' as const } : {}),
  };
}

function spellColors(card: any): string[] {
  if (Array.isArray(card?.colors)) return card.colors.map((c: any) => String(c).toUpperCase());
  const mana = String(card?.mana_cost || card?.manaCost || '');
  return ['W', 'U', 'B', 'R', 'G'].filter((symbol) => new RegExp('\\{[^}]*' + symbol + '[^}]*\\}').test(mana));
}

/** Returns null when the target description is not a purely typed spell phrase. */
export function matchesTypedSpellTarget(stackItem: any, targetType: string): boolean | null {
  const normalized = String(targetType || '').toLowerCase().trim();
  const match = normalized.match(new RegExp('^(' + PHRASE + ')\\s+spell$'));
  if (!match) return null;
  const words = match[1].split(/\s+/);
  if (!words.some((word) => {
    const bare = word.replace(/^non-?/, '');
    return TYPE_WORDS.includes(bare);
  })) return null;

  const card = stackItem?.card || {};
  const typeLine = String(card.type_line || card.typeLine || stackItem?.type_line || '').toLowerCase();
  const has = (word: string) => new RegExp('\\b' + word + '\\b', 'i').test(typeLine);
  const colors = spellColors(card);
  return words.every((word) => {
    const negated = /^non-?(.+)$/.exec(word);
    const bare = negated ? negated[1] : word;
    let result: boolean;
    if (COLOR_WORDS[bare]) result = colors.includes(COLOR_WORDS[bare]);
    else if (bare === 'colorless') result = colors.length === 0;
    else if (bare === 'multicolored') result = colors.length > 1;
    else if (bare === 'monocolored') result = colors.length === 1;
    else if (bare === 'permanent') result = ['artifact', 'creature', 'enchantment', 'planeswalker', 'battle', 'land'].some(has);
    else if (bare === 'historic') result = ['artifact', 'legendary', 'saga'].some(has);
    else result = has(bare);
    return negated ? !result : result;
  });
}
