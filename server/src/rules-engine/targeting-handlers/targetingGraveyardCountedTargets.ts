/**
 * Exact target counts on graveyard card clauses (CR 115.1, 601.2c): "Return two target cards from your graveyard to
 * your hand" (Restock), "Exile two target cards from an opponent's graveyard" (Deadeye Tracker, Spurnmage Advocate).
 * The graveyard card matchers read the type words and scope only, so these asked for a single card. "up to N" is
 * handled by the up-to matchers and is left out here.
 *
 * Public entry symbols: matchCountedGraveyardCardTargets.
 */

const COUNT_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const COUNTED_GRAVEYARD_CARDS = new RegExp(
  String.raw`(?<!\bup to\s)\b(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+target\s+(?:[a-z'-]+\s+){0,4}?cards\b(?:\s+with\s+mana\s+value\s+[^,.;]+?)?\s+(?:from|in)\s+(?:your|an opponent's|a single|a|any|target player's|that player's|their|one)?\s*(?:opponent's\s+)?graveyards?\b`,
  'i',
);

export type CountedGraveyardCardTargets = { readonly count: number; readonly countWord: string };

/** The printed number of graveyard card targets, or null when the clause names one target or "up to N". */
export function matchCountedGraveyardCardTargets(text: string): CountedGraveyardCardTargets | null {
  const match = String(text || '').replace(/\u2019/g, "'").match(COUNTED_GRAVEYARD_CARDS);
  if (!match) return null;
  const countWord = String(match[1] || '').toLowerCase();
  const count = COUNT_WORDS[countWord] ?? parseInt(countWord, 10);
  if (!Number.isFinite(count) || count < 2) return null;
  return { count, countWord };
}
