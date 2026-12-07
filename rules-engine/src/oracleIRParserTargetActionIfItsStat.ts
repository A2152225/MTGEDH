/**
 * "Destroy target nonblack creature if its toughness is less than or equal to
 * the number of cards in your graveyard." (Ghastly Demise)
 *
 * The trailing "if its <power|toughness|mana value> is <comparison> <amount>"
 * is a condition on the target checked on resolution, not part of the target
 * description. Without this split the whole clause became the destroy target
 * text and the creature was destroyed unconditionally.
 */
import type { OracleEffectStep } from './oracleIR';
import { parseObjectSelector } from './oracleIRParserUtils';

const TARGET_ACTION_IF_ITS_STAT =
  /^destroy\s+(.*?\btarget\b.+?)\s+if\s+((?:its|that creature's|that permanent's)\s+(?:power|toughness|mana value)\s+is\s+.+?)\.?$/i;

export function tryParseTargetActionIfItsStatClause(args: {
  readonly clause: string;
  readonly rawClause: string;
  readonly withMeta: (step: any) => OracleEffectStep;
}): OracleEffectStep | null {
  const clause = String(args.clause || '').replace(/\u2019/g, "'").trim();
  const match = clause.match(TARGET_ACTION_IF_ITS_STAT);
  if (!match) return null;
  const targetText = String(match[1] || '').trim();
  const conditionText = String(match[2] || '').trim();
  if (!targetText || !conditionText) return null;
  return args.withMeta({
    kind: 'conditional',
    condition: { kind: 'if', raw: conditionText },
    steps: [{ kind: 'destroy', target: parseObjectSelector(targetText), raw: `destroy ${targetText}` }],
    raw: args.rawClause,
  });
}
