/**
 * Origin parent: rules-engine/src/oracleIRParserParseOracleTextToIR.ts
 * Cluster: Cleave unpaid/paid rules text (CR 702.148a). Unpaid keeps the words
 *   inside square brackets; paid cleave removes those bracketed phrases.
 * Public: normalizeCleaveOracleTextForParsing, effectiveCleaveSpellOracleText
 */

import { unfoldPrintedBracketWords } from './oracleIRExecutorBattlefieldTargetReferenceText';

function squash(text: string): string {
  return String(text || '').replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim();
}

export function removeCleaveBracketedPhrases(text: string): string {
  return squash(String(text || '').replace(/\[[^\]]*\]/g, ' '));
}

export function stripCleaveKeywordCost(text: string): string {
  return squash(String(text || '').replace(/(?:^|[.\n]\s*)Cleave\s+(?:\{[^}]+\})+/gi, ' '));
}

/** Default parse reading: unpaid cleave keeps bracketed words and drops a leftover Cleave cost token. */
export function normalizeCleaveOracleTextForParsing(text: string): string {
  const raw = String(text || '');
  if (!/\bcleave\s+\{/i.test(raw)) return raw;
  // Full printed text still has the reminder; only rewrite audit text that lost the reminder.
  if (/\(you may cast this spell for its cleave cost/i.test(raw)) return raw;
  return unfoldPrintedBracketWords(stripCleaveKeywordCost(raw));
}

export function effectiveCleaveSpellOracleText(text: string, alternateCostId?: string | null): string {
  const raw = String(text || '');
  if (String(alternateCostId || '').trim().toLowerCase() === 'cleave') {
    return stripCleaveKeywordCost(removeCleaveBracketedPhrases(raw));
  }
  return normalizeCleaveOracleTextForParsing(raw);
}
