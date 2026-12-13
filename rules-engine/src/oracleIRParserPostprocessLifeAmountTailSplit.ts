/**
 * Life-change steps whose amount swallowed the rest of the clause.
 *
 * "you gain 3 life and get {E}{E}{E}", "each opponent loses 1 life, you gain 1 life,", "Target player loses 1 life
 * and reveals their hand", "you lose 2 life unless you control another Pirate", "Its controller loses 3 life if
 * you've cast another black spell this turn": the life amount is the leading quantity and the rest is either a
 * sibling instruction (same subject, or a new one) or a condition on the life change (CR 608.2c). Numbers parse
 * strictly since 7c33b589, so these were left with an unknown amount and did nothing; before that the leading
 * number was kept and the rest silently dropped.
 *
 * Public entry symbols: splitLifeAmountTailStep.
 */
import type { OracleEffectStep } from './oracleIR';
import { tryParseLifeAndCombatClause } from './oracleIRParserLifeAndCombatClauses';
import { normalizeLeadingConditionalCondition } from './oracleIRParserSacrificeHelpers';
import { tryParseSimpleActionClause } from './oracleIRParserSimpleActionClauses';
import { tryParseRulesTextClause } from './oracleIRParserStaticAbilityClauses';
import { normalizeClauseForParse, normalizeOracleText, parseQuantity } from './oracleIRParserUtils';
import { tryParseZoneAndRemovalClause } from './oracleIRParserZoneAndRemovalActions';
import { parseOracleTextToIR } from './oracleIRParserParseOracleTextToIR';

const LIFE_CLAUSE = /^(.*?\b(?:gains?|loses?))\s+(that much|that many|x|\d+|[a-z]+)\s+life\b\s*(.*)$/i;
const PLAYER_SUBJECT = /^(?:you|each player|each other player|each opponent|target player|target opponent|that player|that opponent|its controller|its owner|they)\b/i;
/**
 * "unless you control ..." is "if you don't control ..." (and the reverse). Only control conditions are rewritten; a
 * punisher choice ("unless they sacrifice ...") is left alone for the engine to prompt for elsewhere.
 */
function negatedControlCondition(condition: string): string | null {
  if (/^you\s+control\b/i.test(condition)) return condition.replace(/^you\s+control\b/i, "you don't control");
  if (/^you\s+(?:don't|do not)\s+control\b/i.test(condition)) return condition.replace(/^you\s+(?:don't|do not)\s+control\b/i, 'you control');
  return null;
}

let siblingDepth = 0;

/** The sibling instruction as steps: the clause parsers first, then the full parser on the lone sentence. */
function parseSiblingClause(raw: string): OracleEffectStep[] | null {
  const clause = normalizeClauseForParse(raw).clause;
  if (!clause) return null;
  const withMeta = <T extends OracleEffectStep>(value: T) => value;
  const parsed =
    tryParseLifeAndCombatClause({ clause, rawClause: raw, withMeta }) ??
    tryParseSimpleActionClause({ clause, rawClause: raw, withMeta }) ??
    tryParseZoneAndRemovalClause({ clause, rawClause: raw, withMeta }) ??
    tryParseRulesTextClause({ clause, rawClause: raw, withMeta }) ??
    null;
  if (parsed && parsed.kind !== 'unknown') return [parsed];
  if (siblingDepth > 0) return null;
  siblingDepth += 1;
  try {
    const abilities = parseOracleTextToIR(`${raw}.`).abilities || [];
    if (abilities.length !== 1 || abilities[0].type === 'triggered' || abilities[0].type === 'activated') return null;
    const steps = (abilities[0].steps || []) as OracleEffectStep[];
    return steps.length > 0 && steps.every((s) => s.kind !== 'unknown') ? [...steps] : null;
  } finally {
    siblingDepth -= 1;
  }
}

export function splitLifeAmountTailStep(step: OracleEffectStep): readonly OracleEffectStep[] | null {
  if (step.kind !== 'gain_life' && step.kind !== 'lose_life') return null;
  const amount = (step as { amount?: { kind?: string } }).amount;
  if (!amount || amount.kind !== 'unknown') return null;
  const raw = normalizeOracleText(String(step.raw || ''))
    .replace(/\s*\([^)]*\)?\s*$/g, '') // trailing reminder text, closed or cut off
    .replace(/[.")\s]+$/g, '')
    .trim();
  const match = raw.match(LIFE_CLAUSE);
  if (!match) return null;
  const quantity = parseQuantity(String(match[2] || '').trim());
  if (quantity.kind === 'unknown') return null;
  const lead = String(match[1] || '').trim();
  const lifeStep = { ...step, amount: quantity, raw: `${lead} ${String(match[2] || '').trim()} life` } as OracleEffectStep;
  const tail = String(match[3] || '').replace(/^[,\s]+|[,\s]+$/g, '').trim();
  if (!tail) return [lifeStep];
  const sequence = step.sequence ? { sequence: step.sequence } : {};

  const ifTail = tail.match(/^if\s+(.+)$/i);
  if (ifTail) {
    return [{
      kind: 'conditional',
      condition: { kind: 'if', raw: normalizeLeadingConditionalCondition(String(ifTail[1] || '').trim()) },
      steps: [{ ...lifeStep, sequence: undefined } as OracleEffectStep],
      ...sequence,
      raw,
    } as OracleEffectStep];
  }
  const unlessTail = tail.match(/^unless\s+(.+)$/i);
  if (unlessTail) {
    const condition = negatedControlCondition(String(unlessTail[1] || '').trim());
    if (!condition) return null;
    return [{
      kind: 'conditional',
      condition: { kind: 'if', raw: normalizeLeadingConditionalCondition(condition) },
      steps: [{ ...lifeStep, sequence: undefined } as OracleEffectStep],
      ...sequence,
      raw,
    } as OracleEffectStep];
  }

  // A sibling instruction joined by "and" or a comma: "and reveals their hand", ", you gain 1 life".
  const joined = String(match[3] || '').trim().match(/^(?:,\s*(?:and\s+)?|and\s+)(.+)$/i);
  if (!joined) return null;
  const body = String(joined[1] || '').replace(/[,\s]+$/g, '').trim();
  if (!body) return [lifeStep];
  const subject = lead.replace(/\s*\b(?:gains?|loses?)$/i, '').trim();
  const siblingRaw = PLAYER_SUBJECT.test(body) || !subject ? body : `${subject} ${body}`;
  // An imperative tail under "you" ("you gain 5 life and incubate 5") also reads without the subject.
  const sibling = parseSiblingClause(siblingRaw)
    ?? (siblingRaw !== body && /^you$/i.test(subject) ? parseSiblingClause(body) : null)
    ?? [{ kind: 'unknown', raw: siblingRaw } as OracleEffectStep];
  return [lifeStep, ...sibling];
}
