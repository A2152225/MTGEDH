import { readFilterStat } from './oracleIRFilterPowerToughness';
import { getCardManaValue } from './oracleIRExecutorPlayerExileUntilAmount';
import { readCurrentPowerFromHook, readCurrentToughnessFromHook } from './currentPowerToughnessHook';
import { normalizeCreatureTypeWord, permanentHasCreatureType } from '../../shared/src/creatureTypes';
import { getExecutorTypeLineLower, hasExecutorClass } from './oracleIRExecutorPermanentUtils';
import { permanentHasKeywordAbility } from './permanentKeywordAbilities';

export type FilteredBattlefieldCondition =
  | { readonly kind: 'counters'; readonly counter?: string; readonly present: boolean }
  | { readonly kind: 'stat'; readonly stats: readonly ('power' | 'toughness' | 'mana value')[]; readonly mode: 'both' | 'either'; readonly op: 'lt' | 'lte' | 'eq' | 'gte' | 'gt'; readonly value: number }
  | { readonly kind: 'keywords'; readonly keywords: readonly string[]; readonly present: boolean }
  | { readonly kind: 'is_a'; readonly alternatives: readonly (readonly string[])[] };

export interface FilteredBattlefieldDescriptor {
  readonly alternatives: readonly (readonly string[])[];
  readonly conditions: readonly FilteredBattlefieldCondition[];
}

const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const BASE_TYPES = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle', 'permanent'];
const OTHER_SUBTYPES = [
  'plains', 'island', 'swamp', 'mountain', 'forest', 'desert', 'gate', 'cave', 'lair', 'sphere', 'tower', 'urza',
  'aura', 'saga', 'equipment', 'vehicle', 'treasure', 'food', 'clue', 'room', 'shrine', 'curse', 'class',
  'case', 'role', 'rune', 'cartouche', 'background', 'blood', 'map', 'powerstone', 'gold', 'spacecraft',
];
const KEYWORDS = [
  'flying', 'reach', 'trample', 'haste', 'vigilance', 'deathtouch', 'lifelink', 'defender',
  'first strike', 'double strike', 'menace', 'hexproof', 'indestructible', 'shroud', 'flash',
  'flanking', 'shadow', 'fear', 'intimidate', 'horsemanship', 'protection', 'ward',
];

function singularBase(word: string): string {
  if (word === 'wastes') return word;
  for (const type of BASE_TYPES) if (word === type || word === type + 's') return type;
  return word;
}

/** Canonical descriptor for one word, or null if the word is not a known battlefield descriptor. */
function canonicalWord(word: string): string | null {
  const base = singularBase(word);
  if (BASE_TYPES.includes(base)) return base;
  if (COLORS[word] || ['colorless', 'multicolored', 'monocolored', 'legendary', 'basic', 'snow', 'historic',
    'tapped', 'untapped', 'attacking', 'blocking', 'blocked', 'unblocked'].includes(word)) return word;
  if (word === 'token' || word === 'tokens') return 'token';
  for (const sub of OTHER_SUBTYPES) {
    if (word === sub || (sub !== 'plains' && (word === sub + 's' || word === sub + 'es'))) return sub;
  }
  const creature = normalizeCreatureTypeWord(word);
  if (creature) return 'creaturetype:' + creature;
  return null;
}

function canonicalTerm(word: string): string | null {
  const direct = canonicalWord(word);
  if (direct) return direct;
  const negated = word.match(/^non-?(.+)$/);
  if (negated) {
    const inner = canonicalWord(negated[1]);
    if (inner) return '!' + inner;
  }
  return null;
}

function parseNounList(input: string): string[][] | null {
  // "nonartifact, nonblack creatures": comma-joined negations all apply to the same objects.
  let text = input;
  if (!/\b(?:or|and|and\/or)\b/.test(text)) {
    text = text.replace(/\b(non-?[a-z]+)\s*,\s*(?=[a-z])/g, '$1 ').replace(/\b([a-z-]+)\s*,\s*(?=non-?[a-z]+\b)/g, '$1 ');
  }
  const parts = text.split(/\s*,\s*(?:or\s+|and\s+)?|\s+(?:or|and|and\/or)\s+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  // "white or blue permanents": distribute the final noun over preceding descriptors.
  if (parts.length > 1) {
    const last = parts[parts.length - 1].split(/\s+/);
    if (last.length >= 2) {
      const shared = last[last.length - 1];
      for (let i = 0; i < parts.length - 1; i++) {
        const p = parts[i];
        const term = canonicalTerm(p);
        if (!term) continue;
        const base = term.replace(/^!/, '');
        const isDescriptor = COLORS[base] || term.startsWith('!')
          || ['colorless', 'multicolored', 'monocolored', 'legendary', 'basic', 'snow', 'tapped', 'untapped'].includes(base);
        if (isDescriptor) {
          parts[i] = p + ' ' + shared;
        } else if (BASE_TYPES.includes(p) && BASE_TYPES.includes(singularBase(shared))) {
          // "artifact and enchantment creatures" applies the final noun to both adjectives.
          parts[i] = p + ' ' + shared;
        }
      }
    }
  }
  const result: string[][] = [];
  for (const part of parts) {
    const words = part.split(/\s+/);
    const terms: string[] = [];
    for (const word of words) {
      const term = canonicalTerm(word);
      if (!term) return null;
      terms.push(term);
    }
    if (!terms.length) return null;
    result.push(terms);
  }
  return result;
}

function parseCondition(text: string): FilteredBattlefieldCondition | null {
  let m: RegExpMatchArray | null;
  if (/^(?:with no counters|without counters|with no counters on (?:them|it)|without counters on (?:them|it))$/.test(text)) {
    return { kind: 'counters', present: false };
  }
  if (/^with (?:a|one or more|any) counters? on (?:them|it)$/.test(text)
    || /^with (?:one or more|any) counters$/.test(text)
    || /^with (?:a )?counters? on (?:them|it)$/.test(text)) {
    return { kind: 'counters', present: true };
  }
  m = text.match(/^(with|without) (?:a|an|one or more|any)?\s*(.+?)\s+counters?(?: on (?:them|it))?$/);
  if (m && m[2] && !/^(?:no|power|toughness)$/.test(m[2])) {
    const counter = m[2].trim();
    if (/^(?:[+-]\d+\/[+-]\d+|[a-z]+)$/.test(counter)) {
      return { kind: 'counters', counter, present: m[1] === 'with' };
    }
  }
  m = text.match(/^with (power or toughness|power and toughness|power|toughness|mana value) (\d+)(?: (or less|or greater|or more|or fewer))?$/);
  if (m) {
    const stats = (m[1].startsWith('power ') ? ['power', 'toughness'] : [m[1]]) as ('power' | 'toughness' | 'mana value')[];
    const op = !m[3] ? 'eq' : /less|fewer/.test(m[3]) ? 'lte' : 'gte';
    return { kind: 'stat', stats, mode: m[1] === 'power or toughness' ? 'either' : 'both', op, value: Number(m[2]) };
  }
  m = text.match(/^with (power|toughness|mana value) (less|greater) than (\d+)$/);
  if (m) {
    return { kind: 'stat', stats: [m[1] as 'power' | 'toughness' | 'mana value'], mode: 'both', op: m[2] === 'less' ? 'lt' : 'gt', value: Number(m[3]) };
  }
  m = text.match(/^(with|without) (.+)$/);
  if (m) {
    const keywords = m[2].split(/\s*,\s*(?:or\s+)?|\s+or\s+/).filter(Boolean);
    if (keywords.length && keywords.every((k) => KEYWORDS.includes(k))) {
      return { kind: 'keywords', keywords, present: m[1] === 'with' };
    }
  }
  m = text.match(/^(?:that's|that is|that are) (?:an? )?(.+)$/);
  if (m) {
    const alternatives = parseNounList(m[1].replace(/\b(?:a|an)\s+/g, ''));
    if (alternatives) return { kind: 'is_a', alternatives };
  }
  return null;
}

export interface ParsedFilteredBattlefieldSelector {
  readonly controllerFilter: 'any' | 'you' | 'opponents';
  readonly excludeSourceId: boolean;
  readonly filtered: FilteredBattlefieldDescriptor;
}

/** Strict parser: every word must be understood, otherwise the selector is left alone. */
export function parseFilteredBattlefieldDescriptor(raw: string): ParsedFilteredBattlefieldSelector | null {
  let text = String(raw || '').replace(/\u2019/g, "'").toLowerCase().replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  if (!text || /^target\b/.test(text)) return null;
  text = text.replace(/(\b(?:and|or)\s+|,\s*)(?:each|all)\s+/g, '$1');
  let explicitMass = false;
  if (/^(?:all|each)\s+/.test(text)) {
    explicitMass = true;
    text = text.replace(/^(?:all|each)\s+/, '');
  }
  let excludeSourceId = false;
  if (/^other\s+/.test(text)) {
    excludeSourceId = true;
    text = text.replace(/^other\s+/, '');
  }
  const otherThan = text.match(/\s+other than this (?:creature|permanent|artifact|enchantment|land|planeswalker)$/);
  if (otherThan) {
    excludeSourceId = true;
    text = text.slice(0, otherThan.index).trim();
  }

  let controllerFilter: ParsedFilteredBattlefieldSelector['controllerFilter'] = 'any';
  const controllerPatterns: Array<[RegExp, 'you' | 'opponents']> = [
    [/\s+you control\b/, 'you'],
    [/\s+your opponents control\b/, 'opponents'],
    [/\s+you don't control\b/, 'opponents'],
    [/\s+an opponent controls\b/, 'opponents'],
  ];
  let controlMatches = 0;
  for (const [pattern, filter] of controllerPatterns) {
    if (pattern.test(text)) {
      controlMatches++;
      controllerFilter = filter;
      text = text.replace(pattern, '').trim();
    }
  }
  if (controlMatches > 1) return null;

  const conditions: FilteredBattlefieldCondition[] = [];
  const conditionStart = text.search(/\s+(?:with|without|that's|that is|that are)\s+/);
  if (conditionStart >= 0) {
    const condition = parseCondition(text.slice(conditionStart).trim());
    if (!condition) return null;
    conditions.push(condition);
    text = text.slice(0, conditionStart).trim();
  }
  if (!text) return null;
  const alternatives = parseNounList(text);
  if (!alternatives) return null;

  if (!explicitMass && controlMatches === 0) {
    // Bare plural groups such as "creatures with no counters on them".
    if (!/(?:s|elves|wolves|dwarves|equipment)$/.test(text.split(/\s+/).pop() || '')) return null;
  }
  // Like the established selector grammar, keyword qualifiers describe creatures only.
  if (conditions.some((condition) => condition.kind === 'keywords')
    && !alternatives.every((alt) => alt.some((term) => term === 'creature' || term.startsWith('creaturetype:')))) return null;
  // A lone modifier is not a noun phrase unless it describes a token or a subtype.
  for (const alt of alternatives) {
    const last = alt[alt.length - 1];
    if (last.startsWith('!')) return null;
    if (COLORS[last] || ['colorless', 'multicolored', 'monocolored', 'legendary', 'basic', 'snow', 'historic',
      'tapped', 'untapped', 'attacking', 'blocking', 'blocked', 'unblocked'].includes(last)) return null;
  }
  return { controllerFilter, excludeSourceId, filtered: { alternatives, conditions } };
}

function colorLetters(perm: any): string[] {
  const colors = Array.isArray(perm?.colors) ? perm.colors : Array.isArray(perm?.card?.colors) ? perm.card.colors : [];
  return colors.map((color: unknown) => {
    const value = String(color || '').trim().toLowerCase();
    return COLORS[value] || value.toUpperCase();
  }).filter((color: string) => /^[WUBRG]$/.test(color));
}

function isToken(perm: any): boolean {
  return Boolean(perm?.isToken || perm?.is_token || perm?.card?.isToken);
}

// Live combat records blockers in blockedBy; blocked/isBlocked are the older flags.
function isBlockedPermanent(perm: any): boolean {
  return Boolean(perm?.blocked || perm?.isBlocked) || (Array.isArray(perm?.blockedBy) && perm.blockedBy.length > 0);
}

function matchesTerm(perm: any, term: string, battlefield?: readonly unknown[]): boolean {
  if (term.startsWith('!')) return !matchesTerm(perm, term.slice(1), battlefield);
  const colors = colorLetters(perm);
  if (COLORS[term]) return colors.includes(COLORS[term]);
  if (term === 'colorless') return colors.length === 0;
  if (term === 'multicolored') return new Set(colors).size > 1;
  if (term === 'monocolored') return new Set(colors).size === 1;
  if (term === 'token') return isToken(perm);
  if (term === 'tapped') return Boolean(perm?.tapped || perm?.isTapped);
  if (term === 'untapped') return !perm?.tapped && !perm?.isTapped;
  if (term === 'attacking') return Boolean(perm?.attacking || perm?.isAttacking || perm?.attackingPlayerId);
  if (term === 'blocking') return Array.isArray(perm?.blocking) ? perm.blocking.length > 0 : Boolean(perm?.blocking || perm?.isBlocking);
  if (term === 'blocked') return isBlockedPermanent(perm);
  if (term === 'unblocked') return matchesTerm(perm, 'attacking') && !isBlockedPermanent(perm);
  if (term === 'permanent') return true;
  if (BASE_TYPES.includes(term)) return hasExecutorClass(perm, term);
  const words = getExecutorTypeLineLower(perm).split(/[\s\u2014\u2013,]+/).filter(Boolean);
  if (term === 'historic') return words.includes('artifact') || words.includes('legendary') || words.includes('saga');
  if (term.startsWith('creaturetype:')) {
    const type = term.slice('creaturetype:'.length);
    if (!hasExecutorClass(perm, 'creature') && !words.includes('kindred') && !words.includes('tribal')) return false;
    return permanentHasCreatureType(perm, type) || words.includes(type);
  }
  return words.includes(term);
}

function statValue(perm: any, stat: 'power' | 'toughness' | 'mana value', state?: unknown): number {
  if (stat !== 'mana value') {
    const current = readFilterStat(perm, stat, state) ?? (state ? (stat === 'power' ? readCurrentPowerFromHook(state, perm) : readCurrentToughnessFromHook(state, perm)) : null);
    if (current !== null) return current;
  }
  if (stat === 'mana value') {
    const value = perm?.card ? (getCardManaValue(perm.card) ?? perm.card.cmc ?? perm.card.manaValue ?? perm?.cmc) : perm?.cmc;
    if (value !== undefined && value !== null && Number.isFinite(Number(value))) return Number(value);
    return 0;
  }
  const effective = stat === 'power' ? perm?.effectivePower ?? perm?.power : perm?.effectiveToughness ?? perm?.toughness;
  if (effective !== undefined && effective !== null && Number.isFinite(Number(effective))) return Number(effective);
  const base = stat === 'power' ? perm?.basePower ?? perm?.card?.power : perm?.baseToughness ?? perm?.card?.toughness;
  let value = Number.parseInt(String(base ?? 0), 10);
  if (!Number.isFinite(value)) value = 0;
  value += Number(perm?.counters?.['+1/+1'] || 0) - Number(perm?.counters?.['-1/-1'] || 0);
  for (const modifier of Array.isArray(perm?.modifiers) ? perm.modifiers : []) {
    if (modifier?.type === 'powerToughness') value += Number(modifier[stat] || 0);
  }
  return value;
}

export function permanentMatchesFilteredBattlefieldDescriptor(
  perm: unknown,
  descriptor: FilteredBattlefieldDescriptor,
  battlefield?: readonly unknown[],
  state?: unknown,
): boolean {
  const p = perm as any;
  if (!p) return false;
  if (!descriptor.alternatives.some((alt) => alt.every((term) => matchesTerm(p, term, battlefield)))) return false;
  return descriptor.conditions.every((condition) => {
    if (condition.kind === 'is_a') {
      return condition.alternatives.some((alt) => alt.every((term) => matchesTerm(p, term, battlefield)));
    }
    if (condition.kind === 'counters') {
      const counters = p.counters || {};
      let present = false;
      if (Array.isArray(counters)) {
        present = counters.some((c: any) => (!condition.counter || String(c?.type || c?.kind || c?.name || '') === condition.counter)
          && Number(c?.count ?? c?.amount ?? 1) > 0);
      } else {
        present = Object.entries(counters).some(([key, value]) => (key !== 'damage' || condition.counter === 'damage') && (!condition.counter || key === condition.counter) && Number(value) > 0);
      }
      return present === condition.present;
    }
    if (condition.kind === 'keywords') {
      if (condition.present) return condition.keywords.some((k) => permanentHasKeywordAbility(p, k, battlefield as any[]));
      return condition.keywords.every((k) => !permanentHasKeywordAbility(p, k, battlefield as any[]));
    }
    const checks = condition.stats.map((stat) => {
      const value = statValue(p, stat, state);
      switch (condition.op) {
        case 'lt': return value < condition.value;
        case 'lte': return value <= condition.value;
        case 'eq': return value === condition.value;
        case 'gte': return value >= condition.value;
        case 'gt': return value > condition.value;
      }
    });
    return condition.mode === 'either' ? checks.some(Boolean) : checks.every(Boolean);
  });
}

/** Prefer the established selector unless it omitted a restriction on "permanents". */
export function mergeFilteredBattlefieldSelector<T extends {
  readonly kind: 'battlefield_selector';
  readonly types: readonly string[];
  readonly filteredDescriptor?: FilteredBattlefieldDescriptor;
}>(
  existing: T | null,
  target: { readonly kind: string; readonly text?: string },
): T | null {
  if (target.kind !== 'raw') return existing;
  const text = String(target.text || '').trim();
  if (!text || /^target\b/i.test(text)) return existing;
  if (existing) {
    const broad = existing.types.length > 0 && existing.types.every((t) => t === 'permanent' || t === 'nonland_permanent');
    if (!broad) return existing;
  }
  const parsed = parseFilteredBattlefieldDescriptor(text);
  if (!parsed) return existing;
  if (existing) {
    const restricted = parsed.filtered.conditions.length > 0;
    if (!restricted) return existing;
  }
  return {
    kind: 'battlefield_selector',
    types: ['permanent'],
    controllerFilter: parsed.controllerFilter,
    excludeSourceId: parsed.excludeSourceId,
    filteredDescriptor: parsed.filtered,
  } as unknown as T;
}
