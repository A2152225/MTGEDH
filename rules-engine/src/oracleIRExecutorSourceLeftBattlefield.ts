// A step that acts on its own source ("this enchantment", "this creature", "~") after that source left the
// battlefield does nothing: the object that left is a new object (CR 400.7), so there is nothing to act on.
// Step handlers report that as a legal no-op instead of a missing-target gap.
// Public entry: isSourceSelfTargetText, sourceLeftBattlefieldNoop.

import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { normalizeSelfReferenceText } from './oracleIRExecutorBattlefieldSelfReference';

const SELF_TARGET_RE =
  /^(?:~|this (?:creature|artifact|enchantment|land|permanent|planeswalker|aura|equipment|vehicle|saga|battle|class|case|room|fortification|siege))$/;

/** "this enchantment" / "this creature" / "~" (the source itself), not "it" or another object. */
export function isSourceSelfTargetText(text: string): boolean {
  return SELF_TARGET_RE.test(normalizeSelfReferenceText(text));
}

/** No-op result when the step's own source is no longer on the battlefield; null when the step should go on. */
export function sourceLeftBattlefieldNoop(
  state: GameState,
  ctx: Pick<OracleIRExecutionContext, 'sourceId'>,
  targetText: string,
  raw: string,
): { applied: true; state: GameState; log: string[] } | null {
  if (!isSourceSelfTargetText(targetText)) return null;
  const sourceId = String(ctx?.sourceId || '').trim();
  if (!sourceId) return null;
  const battlefield = Array.isArray((state as any)?.battlefield) ? ((state as any).battlefield as any[]) : [];
  if (battlefield.some((perm: any) => String(perm?.id || '').trim() === sourceId)) return null;
  return { applied: true, state, log: [`Source left the battlefield; nothing to do: ${raw}`] };
}
