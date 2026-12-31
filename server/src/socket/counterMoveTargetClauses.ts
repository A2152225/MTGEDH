/**
 * Two ordered targets for "move ... counters from target A onto another target B".
 * "Another" excludes the first target; "with the same controller" limits the second (CR 115.1, 601.2c).
 * Public: parseCounterMoveTargetText, counterMoveDestinationAllowed, filterCounterMoveDestinations.
 */
export interface CounterMoveTargetText {
  from: string;
  to: string;
  toPhrase: string;
  distinct: boolean;
  sameController: boolean;
}

const MOVE_RE = /\bmove\s+(?:a|an|one|two|three|four|five|x|\d+|any number of|all|up to (?:one|two|three|four|five|x|\d+))\s+(?:[^\s.;:]+\s+)?counters?\s+from\s+(?:another\s+)?target\s+([^.;:]+?)\s+onto\s+(another\s+|a second\s+|second\s+|other\s+)?target\s+([^.;:]+?)(?=[.;]|$)/i;

export function parseCounterMoveTargetText(text: unknown): CounterMoveTargetText | null {
  const m = String(text || '').replace(/[\u2019]/g, "'").match(MOVE_RE);
  if (!m) return null;
  const from = m[1].trim();
  const originalTo = m[3].trim();
  const sameController = /\s+with the same controller$/i.test(originalTo);
  const to = sameController ? originalTo.replace(/\s+with the same controller$/i, '').trim() : originalTo;
  if (/\b(?:cards?|graveyards?|spells?|players?|target)\b/i.test(from + ' ' + to)) return null;
  return {
    from,
    to,
    toPhrase: (m[2] || '') + originalTo,
    distinct: Boolean(m[2]),
    sameController,
  };
}

function permanent(game: any, id: unknown): any {
  const wanted = String(id && typeof id === 'object' ? (id as any).id || '' : id || '');
  return ((game?.state?.battlefield || []) as any[]).find((p: any) => p && String(p.id) === wanted);
}

export function counterMoveDestinationAllowed(game: any, originId: unknown, destinationId: unknown, move: Pick<CounterMoveTargetText, 'distinct' | 'sameController'>): boolean {
  const id = (v: any) => String(v && typeof v === 'object' ? v.id || '' : v || '');
  const origin = id(originId);
  const destination = id(destinationId);
  if (!origin || !destination) return false;
  if (move.distinct && origin === destination) return false;
  if (!move.sameController) return true;
  const a = permanent(game, origin);
  const b = permanent(game, destination);
  return Boolean(a && b) && String(a.controller || '') === String(b.controller || '');
}

export function filterCounterMoveDestinations<T extends { id?: unknown }>(game: any, originId: unknown, destinations: readonly T[], move: Pick<CounterMoveTargetText, 'distinct' | 'sameController'>): T[] {
  if (!move.distinct && !move.sameController) return [...destinations];
  return destinations.filter((entry) => counterMoveDestinationAllowed(game, originId, entry?.id, move));
}

/** Apply dependent counter-move restrictions to a spell's target prompts after one answer. */
export function applyCounterMoveSpellTargetAnswer(game: any, pendingCast: any, step: any, selections: readonly string[], remaining: readonly any[]): boolean {
  const move = parseCounterMoveTargetText(step?.spellCastContext?.oracleText);
  if (!move || (!move.distinct && !move.sameController)) return true;
  const current: any = step;
  const isOrigin = String(current.targetDescription || '').toLowerCase() === move.from.toLowerCase();
  const isDestination = !isOrigin || String(current.targetDescription || '').toLowerCase() === move.toPhrase.toLowerCase();
  if (isDestination && current.targetDescription !== undefined
      && String(current.targetDescription).toLowerCase() === move.toPhrase.toLowerCase()) {
    const originId = pendingCast.counterMoveOriginId;
    if (originId) {
      return selections.every((id) => filterCounterMoveDestinations(game, originId, [{ id }], move).length === 1);
    }
    return true;
  }
  if (!isOrigin || selections.length === 0) return true;
  pendingCast.counterMoveOriginId = String(selections[0]);
  for (const next of remaining) {
    if (String(next?.id || '') === String(current.id || '')) continue;
    if (String(next?.targetDescription || '').toLowerCase() !== move.toPhrase.toLowerCase()) continue;
    next.validTargets = filterCounterMoveDestinations(game, pendingCast.counterMoveOriginId, Array.isArray(next.validTargets) ? next.validTargets : [], move);
    next.secondTarget = true;
    next.priorAbilityTargets = [pendingCast.counterMoveOriginId];
  }
  return true;
}

/** Origins that leave at least one legal destination. */
export function filterCounterMoveOrigins<T extends { id?: unknown }>(game: any, origins: readonly T[], destinations: readonly { id?: unknown }[], move: CounterMoveTargetText): T[] {
  if (!move.distinct && !move.sameController) return [...origins];
  return origins.filter((origin) => destinations.some((destination) => counterMoveDestinationAllowed(game, origin?.id, destination?.id, move)));
}
