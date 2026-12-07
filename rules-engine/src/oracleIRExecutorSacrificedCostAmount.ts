/**
 * Amounts that read the last-known information of a permanent sacrificed to pay a cost (CR 608.2h / 112.7a):
 * "the sacrificed artifact's mana value" (Bosh, Iron Golem), "the sacrificed creature's toughness",
 * "the number of red mana symbols in the sacrificed creature's mana cost" (Fiery Bombardment).
 */
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';
import { readPermanentPower } from './oracleIRExecutorCreatureStepUtils';

const COLOR_SYMBOL: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

function typeLineOf(entry: any): string {
  return String(entry?.type_line || entry?.card?.type_line || '').toLowerCase();
}

function pickByType(sacrificed: readonly any[], typeWord: string): any | null {
  if (sacrificed.length === 0) return null;
  if (typeWord === 'permanent') return sacrificed[0];
  return sacrificed.find((entry) => new RegExp(`\\b${typeWord}\\b`).test(typeLineOf(entry))) || null;
}

function readToughness(entry: any): number | null {
  for (const value of [entry?.effectiveToughness, entry?.toughness, entry?.card?.toughness]) {
    const n = Number(value);
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(n)) return n;
  }
  return null;
}

function manaCostOf(entry: any): string {
  return String(entry?.mana_cost ?? entry?.card?.mana_cost ?? entry?.manaCost ?? '');
}

/** Returns null when the phrase is not a sacrificed-permanent amount or no matching snapshot exists. */
export function resolveSacrificedPermanentReferenceAmount(normalized: string, sacrificed: readonly any[]): number | null {
  const text = normalized.replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  const stat = text.match(/^(?:equal to )?the sacrificed (creature|artifact|permanent|land|enchantment|planeswalker)'?s (power|toughness|mana value)$/);
  if (stat) {
    const entry = pickByType(sacrificed, stat[1]);
    if (!entry) return null;
    if (stat[2] === 'mana value') {
      const mv = getCardManaValue(entry?.card || entry);
      return mv === null ? 0 : Math.max(0, mv);
    }
    const value = stat[2] === 'power' ? readPermanentPower(entry) : readToughness(entry);
    return value === null ? null : Math.max(0, value);
  }
  const symbols = text.match(/^the number of (white|blue|black|red|green) mana symbols in the sacrificed (creature|artifact|permanent)'?s mana cost$/);
  if (symbols) {
    const entry = pickByType(sacrificed, symbols[2]);
    if (!entry) return null;
    const letter = COLOR_SYMBOL[symbols[1]];
    // Hybrid symbols ({R/G}, {2/R}, {R/P}) count for each color they contain (CR 202.2 / chroma rulings).
    return (manaCostOf(entry).match(/\{[^}]+\}/g) || []).filter((sym) => sym.toUpperCase().includes(letter)).length;
  }
  return null;
}
