import { readFilterStat } from '../../../rules-engine/src/oracleIRFilterPowerToughness.js';
/**
 * Shared additional-cost type-line matching.
 *
 * Sacrifice/return cost filters were previously tested with
 * typeLine.includes(filter), which fails for:
 *   - "artifact or creature" (no type line contains that whole phrase)
 *   - "nonland" (the substring "nonland" never appears on a type line)
 *   - "creature or pay" leftover from "sacrifice a creature or pay N life"
 *   - "creature with power 4 or greater" (Savage Order): the stat qualifier is split off and
 *     checked against the permanent (power / toughness / mana value; or greater|more|less|fewer, or exact).
 */

type AdditionalCostStatQualifier = { stat: 'power' | 'toughness' | 'mana value'; value: number; comparison: '>=' | '<=' | '=' };

const STAT_QUALIFIER_RE = /\s*\bwith (?:a )?(power|toughness|mana value|converted mana cost) (\d+)(?: or (greater|more|less|fewer))?\b/g;

function splitAdditionalCostQualifiers(filter: string): { typeFilter: string; qualifiers: AdditionalCostStatQualifier[] } {
  const qualifiers: AdditionalCostStatQualifier[] = [];
  const typeFilter = filter.replace(STAT_QUALIFIER_RE, (_m, stat: string, value: string, direction?: string) => {
    qualifiers.push({
      stat: stat === 'converted mana cost' ? 'mana value' : (stat as AdditionalCostStatQualifier['stat']),
      value: Number.parseInt(value, 10),
      comparison: !direction ? '=' : (direction === 'greater' || direction === 'more' ? '>=' : '<='),
    });
    return '';
  }).trim();
  return { typeFilter, qualifiers };
}

function permanentStat(permanent: any, stat: AdditionalCostStatQualifier['stat'], state?: any): number {
  const live = state && stat !== 'mana value' ? readFilterStat(permanent, stat, state) : null;
  if (live !== null) return live;
  const card = permanent?.card || {};
  const raw = stat === 'power'
    ? (permanent?.effectivePower ?? permanent?.power ?? card.power)
    : stat === 'toughness'
      ? (permanent?.effectiveToughness ?? permanent?.toughness ?? card.toughness)
      : (card.cmc ?? card.mana_value ?? permanent?.cmc);
  const value = typeof raw === 'string' ? Number.parseInt(raw, 10) : Number(raw);
  return Number.isFinite(value) ? value : 0;
}

export function normalizeAdditionalCostTypeFilter(raw: string | null | undefined): string {
  let filter = String(raw || '').toLowerCase().trim();
  if (!filter) return '';
  filter = filter.replace(/\s+or\s+pay\s+(\{[^}]+\}|\d+\s+life).*$/i, '').trim();
  // "sacrifice a creature or sacrifice a modified creature" (Lethal Throwdown): either option pays the cost.
  filter = filter.replace(/\bor\s+sacrifice\s+(?:a|an|one)\s+/gi, 'or ').trim();
  filter = filter.replace(/\s+(?:permanent|permanents|card|cards)\.?$/i, '').trim();
  return filter;
}

export function parseSacrificeAdditionalCostFilter(raw: string | null | undefined): {
  filter: string;
  orPayLife?: number;
  orPayMana?: string;
} {
  const source = String(raw || '').toLowerCase().trim();
  const life = source.match(/\bor\s+pay\s+(\d+)\s+life\b/i);
  const mana = source.match(/\bor\s+pay\s+((?:\{[^}]+\})+)/i);
  const filter = normalizeAdditionalCostTypeFilter(source);
  const result: { filter: string; orPayLife?: number; orPayMana?: string } = { filter };
  if (life) {
    const amount = Number.parseInt(life[1], 10);
    if (Number.isFinite(amount) && amount > 0) result.orPayLife = amount;
  }
  if (mana) result.orPayMana = mana[1].toUpperCase();
  return result;
}

function typeWords(typeLine: string | null | undefined): string[] {
  return String(typeLine || '')
    .toLowerCase()
    .replace(/[\u2014\u2013-]/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function matchesTypeWord(word: string, types: string[]): boolean {
  if (types.includes(word)) return true;
  if (word.endsWith('ies') && word.length > 4 && types.includes(word.slice(0, -3) + 'y')) return true;
  if (word.endsWith('ves') && word.length > 4 && (types.includes(word.slice(0, -3) + 'f') || types.includes(word.slice(0, -3) + 'fe'))) return true;
  if (word.endsWith('es') && word.length > 3 && types.includes(word.slice(0, -2))) return true;
  if (word.endsWith('s') && word.length > 2 && types.includes(word.slice(0, -1))) return true;
  return false;
}

function tokenMatchesTypes(token: string, types: string[]): boolean {
  const normalized = String(token || '').toLowerCase().trim();
  if (!normalized) return true;
  // "Sacrifice a permanent" (Angelic Purge): the bare noun is left once there is no type word before it.
  if (/^(?:permanent|permanents|card|cards)$/.test(normalized)) return true;
  if (/^non-/.test(normalized) && normalized.length > 4) {
    return !matchesTypeWord(normalized.slice(4), types);
  }
  if (/^non/.test(normalized) && normalized.length > 3) {
    return !matchesTypeWord(normalized.slice(3), types);
  }
  // "sacrifice a legendary creature" (Ultimate Nullification): every word of a multi-word filter must match.
  const words = normalized.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    return words.every((word) => {
      if (/^non-/.test(word) && word.length > 4) return !matchesTypeWord(word.slice(4), types);
      return matchesTypeWord(word, types);
    });
  }
  return matchesTypeWord(normalized, types);
}

export function typeLineMatchesAdditionalCostFilter(
  typeLine: string | null | undefined,
  filter?: string | null,
): boolean {
  const normalized = splitAdditionalCostQualifiers(normalizeAdditionalCostTypeFilter(filter)).typeFilter;
  if (!normalized) return true;
  const types = typeWords(typeLine);
  const alternatives = normalized.split(/\s+or\s+/).map((part) => part.trim()).filter(Boolean);
  if (alternatives.length === 0) return true;
  return alternatives.some((token) => tokenMatchesTypes(token, types));
}

const COLOR_CODES: Record<string, string> = {
  white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C',
};

function permanentColorCodes(permanent: any): string[] {
  const raw = permanent?.card?.colors ?? permanent?.colors ?? [];
  return (Array.isArray(raw) ? raw : []).map((code) => String(code || '').toUpperCase());
}

function matchesColorWord(word: string, colors: string[]): boolean {
  const code = COLOR_CODES[word];
  if (!code) return false;
  if (code === 'C') return colors.length === 0 || colors.every((entry) => entry === 'C');
  return colors.includes(code);
}

/**
 * "Sacrifice a blue permanent" keeps the color word after "permanent" is stripped.
 * The color is on the card, not the type line.
 * Returns null when the filter has no color word, so the type-line check still runs.
 */
function permanentMatchesColorQualifiedFilter(permanent: any, typeFilter: string): boolean | null {
  if (!typeFilter) return null;
  const alternatives = typeFilter.split(/\s+or\s+/).map((part) => part.trim()).filter(Boolean);
  if (!alternatives.some((alt) => alt.split(/\s+/).some((word) => COLOR_CODES[word]))) return null;
  const colors = permanentColorCodes(permanent);
  const typeLine = permanent?.card?.type_line || permanent?.type_line || '';
  return alternatives.some((alt) => {
    const words = alt.split(/\s+/).filter(Boolean);
    const colorWords = words.filter((word) => COLOR_CODES[word]);
    const typeWords = words.filter((word) => !COLOR_CODES[word]);
    if (colorWords.length > 0 && !colorWords.every((word) => matchesColorWord(word, colors))) return false;
    if (typeWords.length === 0) return true;
    return typeLineMatchesAdditionalCostFilter(typeLine, typeWords.join(' '));
  });
}

export function permanentMatchesAdditionalCostTypeFilter(permanent: any, filter?: string | null, state?: any): boolean {
  const typeLine = permanent?.card?.type_line || permanent?.type_line || '';
  const { typeFilter } = splitAdditionalCostQualifiers(normalizeAdditionalCostTypeFilter(filter));
  const colorMatch = permanentMatchesColorQualifiedFilter(permanent, typeFilter);
  const typeOk = colorMatch === null ? typeLineMatchesAdditionalCostFilter(typeLine, filter) : colorMatch;
  if (!typeOk) return false;
  const { qualifiers } = splitAdditionalCostQualifiers(normalizeAdditionalCostTypeFilter(filter));
  return qualifiers.every((q) => {
    const value = permanentStat(permanent, q.stat, state);
    return q.comparison === '>=' ? value >= q.value : q.comparison === '<=' ? value <= q.value : value === q.value;
  });
}
