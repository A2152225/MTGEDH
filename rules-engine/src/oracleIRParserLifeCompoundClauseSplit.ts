/**
 * Origin: am17 cluster 9 (unknown_amount, compound literal life clauses). A life clause that still carries
 * the rest of its sentence ("each opponent loses 1 life, you gain 1 life," / "target player loses 1 life,
 * discards a card" / "gain 6 life," / "you gain 5 life and incubate 5") parsed as an unknown amount
 * "1 life, you gain 1 life,". Split it into the life clause plus each following action, with the implied
 * subject carried over. Applies only when the whole clause parses to a life step with an unknown amount
 * and every piece of the remainder parses to a known step; "unless"/"if"/"instead"/"for each" remainders
 * stay as they are (they need cost, condition or count grammar, not a split).
 * A following "then <verb>s ..." clause with no subject ("then sacrifices a land of their choice") takes the
 * player subject of the clause before it instead of defaulting to you.
 * Public: splitLifeCompoundClauses, splitLifeCompoundClause.
 */
import type { OracleEffectStep } from './oracleIR';

const LIFE_QTY = '(?:\\d+|x|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty)';
const PLAYER_SUBJECT = '(?:you|each player|each opponent|each other player|target player|target opponent|that player|that opponent|its controller|its owner|they|defending player|the chosen player)';
const LIFE_CLAUSE = new RegExp('^(' + PLAYER_SUBJECT + '\\s+)?(lose|loses|gain|gains)\\s+(' + LIFE_QTY + ')\\s+life(?:(?:,\\s*(?:and\\s+)?|\\s+and\\s+)(.+))?$', 'i');
const STARTS_WITH_SUBJECT = new RegExp('^' + PLAYER_SUBJECT + '\\b', 'i');
const BLOCKED_REMAINDER = /\b(?:unless|instead|if|for each|equal to|where|plus|minus|rather than)\b/i;

function isUnknownLifeStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'lose_life' && step.kind !== 'gain_life') return false;
  const amount = (step as { amount?: { kind?: string; raw?: string } }).amount;
  if (amount?.kind === 'unknown') return true;
  // "Each player loses X life, discards X cards, ...": the list stayed in a reference amount.
  return amount?.kind === 'reference_amount' && new RegExp('^' + LIFE_QTY + '\\s+life(?:,|\\s+and\\s)', 'i').test(String(amount.raw || '').trim());
}

function isLiteralLifeStep(step: OracleEffectStep): boolean {
  if (step.kind !== 'lose_life' && step.kind !== 'gain_life') return false;
  const amount = (step as { amount?: { kind?: string } }).amount;
  return amount?.kind === 'number' || amount?.kind === 'x';
}

/** Later pieces name the same player without re-targeting ("target opponent" -> "that player"). */
function followupSubject(subject: string): string {
  const lower = subject.toLowerCase();
  if (lower === 'target player' || lower === 'target opponent') return 'that player';
  return lower;
}

export function splitLifeCompoundClause(args: {
  rawClause: string;
  parseEffectClauseToStep: (rawClause: string) => OracleEffectStep;
}): string[] | null {
  const { parseEffectClauseToStep } = args;
  // A trailing reminder parenthetical ("get {E}{E}{E} (three energy counters)") is not part of the action.
  const text = String(args.rawClause || '').replace(/\s+/g, ' ').trim().replace(/\s*\([^()]*\)\s*\.?$/, '');
  if (!text || /[()"]/.test(text)) return null;
  const stripped = text.replace(/[\s.,;]+$/, '');
  const match = stripped.match(LIFE_CLAUSE);
  if (!match) return null;
  if (!isUnknownLifeStep(parseEffectClauseToStep(text))) return null;

  const subject = String(match[1] || '').trim();
  const first = (subject ? subject + ' ' : '') + match[2] + ' ' + match[3] + ' life';
  if (!isLiteralLifeStep(parseEffectClauseToStep(first))) return null;
  const rest = String(match[4] || '').trim();
  if (!rest) return [first];
  if (BLOCKED_REMAINDER.test(rest)) return null;

  const pieces = rest.split(/\s*,\s*(?:and\s+|then\s+)?|\s+and\s+/).map((piece) => piece.trim()).filter(Boolean);
  if (pieces.length === 0) return null;
  const carried = followupSubject(subject);
  const clauses: string[] = [first];
  for (const piece of pieces) {
    const candidates = STARTS_WITH_SUBJECT.test(piece) || !carried ? [piece] : [carried + ' ' + piece, piece];
    const parsed = candidates.find((candidate) => parseEffectClauseToStep(candidate).kind !== 'unknown');
    if (!parsed) return null;
    clauses.push(parsed);
  }
  return clauses;
}

const THEN_THIRD_PERSON = /^then\s+((?:sacrifices|discards|mills|draws|loses|gains|exiles|shuffles|reveals|puts|returns|creates|searches)\b.*)$/i;

/** "Each player loses 1 life, discards a card, ..., then sacrifices a land": the then-clause keeps that subject. */
function carrySubjectIntoThenClauses(
  clauses: readonly string[],
  parseEffectClauseToStep: (rawClause: string) => OracleEffectStep,
): string[] {
  const out: string[] = [];
  for (const clause of clauses) {
    const previous = out.length > 0 ? out[out.length - 1] : '';
    const then = String(clause || '').trim().match(THEN_THIRD_PERSON);
    const subject = previous.match(new RegExp('^(' + PLAYER_SUBJECT + ')\\s', 'i'))?.[1];
    if (then && subject && subject.toLowerCase() !== 'you') {
      const candidate = 'then ' + followupSubject(subject) + ' ' + then[1];
      const original = parseEffectClauseToStep(clause);
      const carried = parseEffectClauseToStep(candidate);
      if (original.kind !== 'unknown' && carried.kind === original.kind) {
        out.push(candidate);
        continue;
      }
    }
    out.push(clause);
  }
  return out;
}

export function splitLifeCompoundClauses(
  clauses: readonly string[],
  parseEffectClauseToStep: (rawClause: string) => OracleEffectStep,
): string[] {
  let changed = false;
  const split = clauses.flatMap((clause) => {
    const pieces = splitLifeCompoundClause({ rawClause: clause, parseEffectClauseToStep });
    if (pieces) changed = true;
    return pieces ?? [clause];
  });
  return changed ? carrySubjectIntoThenClauses(split, parseEffectClauseToStep) : split;
}
