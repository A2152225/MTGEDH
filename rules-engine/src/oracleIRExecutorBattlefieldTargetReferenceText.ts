// Extracted from oracleIRExecutorBattlefieldStepHandlers.ts.
// Cluster: normalizeBattlefieldTargetReferenceText.
// Public entry: normalizeBattlefieldTargetReferenceText, unfoldPrintedBracketWords.

/** Cleave's unpaid reading keeps the words inside square brackets (CR 702.148a). Loyalty costs stay bracketed. */
export function unfoldPrintedBracketWords(value: string): string {
  return value
    .replace(/\[([^\]]+)\]/g, (whole, inner: string) => {
      const text = String(inner || '').trim();
      if (/^[+\-\u2212]?(?:\d+|x)$/i.test(text)) return whole;
      return ` ${text} `;
    })
    .replace(/[ \t]{2,}/g, ' ');
}

export function normalizeBattlefieldTargetReferenceText(value: string): string {
  return unfoldPrintedBracketWords(String(value || ''))
    .replace(/\u2019/g, "'")
    .trim()
    .replace(/^when you do,\s*/i, '')
    .replace(/\s+at the beginning of the next end step.*$/i, '')
    .replace(/\s+or if it would leave the battlefield.*$/i, '')
    .replace(/\s+instead$/i, '')
    .replace(/\s+at end of combat$/i, '')
    .replace(/\s+this turn$/i, (match, offset, whole) => {
      // Keep history qualifiers such as "attacked this turn" (Own the Day).
      // Bare trailing "this turn" is a duration and can still be stripped.
      const before = String(whole || '').slice(0, offset);
      if (/\b(?:attacked|attack|entered|blocked|dealt|drawn|cast|cycled|sacrificed|discarded)$/i.test(before.trim())) {
        return match;
      }
      return '';
    })
    .replace(/\s+doesn['']t untap during its controller(?:'s)? next untap step$/i, '')
    // Banisher Priest / Palace Jailer / Oblivion Ring style linked-exile duration.
    .replace(/\s+until (?:this (?:permanent|creature|artifact|enchantment|aura|vehicle)|it|[^.]+?) leaves the battlefield\b.*$/i, '')
    .replace(/\s+until an opponent becomes the monarch\b.*$/i, '')
    .replace(/^x target /i, 'up to x target ')
    .replace(/[.\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
