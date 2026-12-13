/**
 * socket/interaction-handlers/activationTapOtherCostTypes.ts
 *
 * Type phrase of a "tap an untapped <phrase> you control" activation cost as targetFilter.types
 * alternatives (any one matches), for phrases the word-split parser misread:
 *   - "artifact or creature" (Citanul Stalwart, Moonsnare Prototype): "or" was taken as a subtype.
 *   - "legendary permanent" (Honor-Worn Shaku): the supertype was dropped and "permanent" was a subtype.
 *   - color words ("red creature"): a color is not on the type line.
 * Each alternative is matched word by word by permanentMatchesTargetTypes (color, supertype,
 * token/nontoken, card type, subtype, "permanent"). Other phrases return null and keep the old parse.
 * Public entry symbol: tapOtherCostTypeAlternatives.
 */

const NEEDS_ALTERNATIVES = /\b(?:or|legendary|snow|basic|permanents?|white|blue|black|red|green|colorless|multicolored|monocolored)\b/i;

export function tapOtherCostTypeAlternatives(phrase: unknown): string[] | null {
  const text = String(phrase || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text || !NEEDS_ALTERNATIVES.test(text)) return null;
  const alternatives = text
    .split(/\s*,\s*(?:or\s+)?|\s+or\s+/)
    .map((alt) => alt.split(' ').filter((word) => word && word !== 'permanent' && word !== 'permanents').join(' ') || 'permanent')
    .filter(Boolean);
  return alternatives.length > 0 ? alternatives : null;
}
