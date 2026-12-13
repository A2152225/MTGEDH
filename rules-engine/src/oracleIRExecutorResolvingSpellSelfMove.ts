// CR 608.2n: an instant or sorcery that tells you to move itself (exile it, shuffle it into its
// owner's library, return it to hand, put it on the bottom) goes there instead of the graveyard.
// While its instructions run, the exile and move_zone handlers often cannot find it.
// This records where the spell should go; the server puts it there as the spell finishes resolving.
// Public entries: applyResolvingSpellSelfMoveFallback, parseResolvingSpellSelfMove.

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export type ResolvingSpellSelfMoveDestination =
  | 'exile'
  | 'library_shuffle'
  | 'library_top'
  | 'library_bottom'
  | 'hand';

export type ResolvingSpellSelfMove = {
  readonly sourceId: string;
  readonly destination: ResolvingSpellSelfMoveDestination;
  readonly timeCounters?: number;
};

const SELF = String.raw`(?:this permanent|this card|this spell)`;
const COUNT_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseResolvingSpellSelfMove(
  stepKind: string,
  raw: string,
  sourceName?: string,
): Omit<ResolvingSpellSelfMove, 'sourceId'> | null {
  const text = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.)]+$/, '').trim();
  if (stepKind === 'exile') {
    const m = text.match(new RegExp(String.raw`^exile ${SELF}(?: with (a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+) time counters? on it)?$`, 'i'));
    if (!m) return null;
    if (!m[1]) return { destination: 'exile' };
    const word = m[1].toLowerCase();
    const n = /^\d+$/.test(word) ? Number(word) : COUNT_WORDS[word];
    return n > 0 ? { destination: 'exile', timeCounters: n } : null;
  }
  if (stepKind === 'move_zone') {
    if (new RegExp(String.raw`^shuffle ${SELF} into (?:its owner's|your) library$`, 'i').test(text)) {
      return { destination: 'library_shuffle' };
    }
    if (new RegExp(String.raw`^put ${SELF} on the bottom of (?:its owner's|your) library$`, 'i').test(text)) {
      return { destination: 'library_bottom' };
    }
    if (new RegExp(String.raw`^put ${SELF} on top of (?:its owner's|your) library$`, 'i').test(text)) {
      return { destination: 'library_top' };
    }
    if (new RegExp(String.raw`^return ${SELF} to (?:its owner's|your) hand$`, 'i').test(text)) {
      return { destination: 'hand' };
    }
    const named = String(sourceName || '').trim();
    if (named && new RegExp(`^return ${escapeRegex(named)} to (?:its owner's|your) hand$`, 'i').test(text)) {
      return { destination: 'hand' };
    }
  }
  return null;
}

/**
 * Wraps an exile/move_zone handler result. When the handler skipped because it could not find
 * the source, and the source is the instant or sorcery that is resolving, the step counts as
 * done. The move happens when the spell leaves the stack. The spell may still be on the stack
 * while its instructions run; the server reads this record as the spell finishes resolving.
 */
export function applyResolvingSpellSelfMoveFallback<R extends { readonly applied: boolean }>(
  result: R,
  state: GameState,
  step: { readonly kind: string; readonly raw?: string },
  ctx: OracleIRExecutionContext,
): R {
  if (result.applied) return result;
  const reason = String((result as any).reason || '');
  if (reason !== 'unsupported_target' && reason !== 'unsupported_selector') return result;
  if ((ctx as any).sourceObjectType !== 'spell') return result;
  const sourceId = String(ctx.sourceId || '').trim();
  if (!sourceId) return result;
  // "(Then put Timetwister into its owner's graveyard.)": the graveyard is where a resolving instant or
  // sorcery goes anyway (CR 608.2n), so the reminder instruction needs no record.
  const selfToGraveyard = String(step.raw || '').replace(/\s+/g, ' ').trim().replace(/[.)]+$/, '').replace(/^\(?then\s+/i, '');
  if (step.kind === 'move_zone' && new RegExp('^put ' + SELF + " into (?:its owner's|your) graveyard$", 'i').test(selfToGraveyard)) {
    return { applied: true, state, log: [String(ctx.sourceName || 'This spell') + ' goes to its graveyard as it finishes resolving'] } as unknown as R;
  }
  const parsed = parseResolvingSpellSelfMove(step.kind, String(step.raw || ''), String(ctx.sourceName || ''));
  if (!parsed) return result;

  const record: ResolvingSpellSelfMove = { sourceId, ...parsed };
  const name = String(ctx.sourceName || 'This spell');
  return {
    applied: true,
    state: { ...(state as any), resolvingSpellSelfMove: record } as GameState,
    log: [`${name} will be put into ${parsed.destination.replace('_', ' ')} as it finishes resolving`],
  } as unknown as R;
}
