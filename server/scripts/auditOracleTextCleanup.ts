/**
 * Oracle-text cleanup for the executor coverage audit (moved out of executor-coverage-audit.ts).
 * Whitespace is collapsed except the line breaks before d20 result rows ("1-9 | ..."), so the
 * parser still builds die_roll_results instead of flattening every row into the main text.
 */

// Runs of spaces/tabs, or a line break that does not start a "<n>[-<m>] |" die-roll result row.
const COLLAPSIBLE_WHITESPACE_KEEPING_DIE_ROWS = /[^\S\n]+|\s*\n\s*(?!\d+(?:\s*[-\u2013\u2014]\s*\d+)?\s*\|)/g;

export function collapseWhitespaceKeepingDieRollRows(text: string): string {
  return String(text || '').replace(COLLAPSIBLE_WHITESPACE_KEEPING_DIE_ROWS, ' ').trim();
}

export function stripKeywordActivationReminders(effectText: string): string {
  return collapseWhitespaceKeepingDieRollRows(String(effectText || '')
    .replace(/\s+equip(?:\{[^}]*\}|\d+\})?(?:\s*\([^)]*\))?\s*$/i, '')
    .replace(/\s+reconfigure(?:\{[^}]*\})?(?:\s*\([^)]*\))?\s*$/i, '')
    .replace(/\s+craft(?:\{[^}]*\}|\d+\})?(?:\s*\([^)]*\))?\s*$/i, '')
    .replace(/(?:^|[.\n]\s*)attach this permanent to target[^\n.]*/gi, (match) => (match.startsWith('.') ? '.' : '')));
}

export function effectTextForIrAudit(effectText: string): string {
  const raw = String(effectText || '').trim();
  const stripped = stripKeywordActivationReminders(collapseWhitespaceKeepingDieRollRows(
    raw
      .replace(/\([^()]*\)/g, ' ')
      .replace(/\s+\)/g, ' ')
      .replace(/\btap enchanted (?:land|creature|permanent):[\s\S]*$/i, ' ')
      .replace(/\bactivate only if[\s\S]*$/i, ' ')
      .replace(/\.\s*\{[WUBRGC\dP/]+\}(?:\{[WUBRGC\dP/]+\})*:\s*[\s\S]*$/i, ' '),
  ));
  return stripped.length >= 4 ? stripped : raw;
}
