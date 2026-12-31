// server/src/state/modules/staticEffectSpec-handlers/staticLordClauseGuard.ts
// "Other <type> creatures get +N/+N" is a static lord only when the clause is not the effect of a
// triggered or activated ability and carries no duration. "When this creature enters, other Mercenary
// creatures get +1/+1 until end of turn." is applied once by resolution, never as a standing anthem.
// Public entry: findStaticLordClause.

const DURATION_RE = /\b(?:until (?:end of (?:turn|combat)|your next turn|the end of your next turn)|this turn|this combat)\b/i;
const NON_STATIC_LEAD_RE = /(?:^|[\s\u2014,])(?:when|whenever|at the beginning of|at end of combat)\b|:/i;

function isStaticClause(oracle: string, match: RegExpMatchArray): boolean {
  const at = match.index ?? 0;
  const lineStart = oracle.lastIndexOf('\n', at) + 1;
  const lead = oracle.slice(lineStart, at);
  if (NON_STATIC_LEAD_RE.test(lead) || DURATION_RE.test(lead)) return false;
  const rest = oracle.slice(at + match[0].length - String(match[3] || '').length);
  const tail = rest.split(/[.\n]/)[0] || '';
  return !DURATION_RE.test(tail);
}

/** First match of a lord pattern (group 3 = tail) that is a genuine static ability. */
export function findStaticLordClause(oracle: string, pattern: RegExp): RegExpMatchArray | null {
  const text = String(oracle || '');
  const all = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
  for (const match of text.matchAll(all)) {
    if (isStaticClause(text, match)) return match;
  }
  return null;
}
