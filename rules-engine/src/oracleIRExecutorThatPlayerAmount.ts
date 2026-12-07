/**
 * Per-player amounts for "each player" effects, evaluated with "that player" bound to the recipient:
 * "half that player's life total, rounded down" (Heartless Hidetsugu),
 * "twice the number of creatures that player controls with flying" (Wing Storm),
 * "the number of creatures they control" (Incite Rebellion).
 */
import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { resolveMassBattlefieldSelector } from './oracleIRExecutorMassBattlefieldSelectorResolver';

const MULTIPLIERS: Record<string, number> = { twice: 2, 'two times': 2, 'three times': 3, 'four times': 4 };

function boundPlayerId(ctx: OracleIRExecutionContext): string {
  return String(ctx.selectorContext?.targetPlayerId || ctx.targetPlayerId || '').trim();
}

/** Returns null when the phrase is not a "that player" amount or no player is bound. */
export function resolveThatPlayerReferenceAmount(
  state: GameState,
  normalized: string,
  ctx: OracleIRExecutionContext,
): number | null {
  const text = normalized.replace(/\u2019/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  if (!/\b(?:that player|they)\b/.test(text)) return null;
  const playerId = boundPlayerId(ctx);
  if (!playerId) return null;

  const half = text.match(/^half (?:that player's|their) life total, rounded (down|up)$/);
  if (half) {
    const player = ((state.players || []) as any[]).find((p) => String(p?.id || '').trim() === playerId);
    const life = Number(player?.life ?? (state as any)?.life?.[playerId]);
    if (!Number.isFinite(life)) return null;
    const value = life / 2;
    return Math.max(0, half[1] === 'down' ? Math.floor(value) : Math.ceil(value));
  }

  const count = text.match(/^(?:(twice|two times|three times|four times) )?the number of (.+?) (?:that player controls|they control)( with [a-z ]+)?$/);
  if (count) {
    // The selector resolver peels "with <keyword>" before the controller phrase.
    const selector = `each ${count[2]} that player controls${count[3] || ''}`;
    const boundCtx = {
      ...ctx,
      targetPlayerId: playerId,
      selectorContext: { ...(ctx.selectorContext || {}), targetPlayerId: playerId },
    } as OracleIRExecutionContext;
    const matches = resolveMassBattlefieldSelector(state, selector, boundCtx);
    if (!matches) return null;
    return matches.length * (count[1] ? MULTIPLIERS[count[1]] : 1);
  }
  return null;
}
