// "there are <N> or more (other) <type>s on the battlefield" and undecided "<A> and <B>" conditions
// that contain one. Fallback only: specific evaluators answer first.
// Public: evaluateBattlefieldCountCondition.
import { hasExecutorClass } from './oracleIRExecutorPermanentUtils';

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const COUNT = /^there (?:is|are) (\w+) or more (other )?(creature|artifact|enchantment|land|planeswalker|permanent)s? on the battlefield\.?$/;

function countClause(clause: string, state: any, sourceId: string): boolean | null {
  const m = clause.trim().match(COUNT);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORDS.indexOf(m[1]);
  if (n < 0) return null;
  const count = ((state?.battlefield || []) as any[]).filter((perm) => perm && perm.phasedOut !== true
    && !(m[2] && sourceId && String(perm.id) === sourceId) && hasExecutorClass(perm, m[3])).length;
  return count >= n;
}

/** "you cast it from your hand", from the zone recorded on the context or the source. */
export function evaluateCastFromHandClause(clause: string, state: any, ctx: any): boolean | null {
  if (clause !== 'you cast it from your hand') return null;
  const zone = String(ctx?.castFromZone || ctx?.selectorContext?.castFromZone || '').trim().toLowerCase();
  if (zone) return zone === 'hand';
  const source = ((state?.battlefield || []) as any[]).find((perm) => ctx?.sourceId && String(perm?.id) === String(ctx.sourceId));
  for (const holder of [ctx, ctx?.selectorContext, source, source?.card]) {
    const flag = holder?.castFromHand ?? holder?.wasCastFromHand;
    if (typeof flag === 'boolean') return flag;
    const from = String(holder?.castSourceZone || holder?.castFromZone || '').trim().toLowerCase();
    if (from) return from === 'hand';
  }
  return null;
}

export function evaluateBattlefieldCountCondition(raw: string, state: any, sourceId: string, evaluate: (part: string) => boolean | null): boolean | null {
  const clause = String(raw || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const single = countClause(clause, state, sourceId);
  if (single !== null) return single;
  const parts = clause.split(/ and (?=there (?:is|are) )|(?<= on the battlefield) and /);
  if (parts.length !== 2 || !parts.some((part) => COUNT.test(part))) return null;
  const results = parts.map((part) => countClause(part, state, sourceId) ?? evaluate(part));
  if (results.includes(false)) return false;
  return results.every((result) => result === true) ? true : null;
}
