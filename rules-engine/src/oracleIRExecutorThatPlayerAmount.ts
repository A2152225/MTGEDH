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
  if (!/\b(?:that player|they|their)\b/.test(text)) return null;
  const playerId = boundPlayerId(ctx);
  if (!playerId) return null;

  const fraction = text.match(/^a (half|third|quarter) of (?:their|that player's) life, rounded (up|down)$/);
  if (fraction) {
    const player = ((state.players || []) as any[]).find((entry) => String(entry?.id || '').trim() === playerId);
    const life = Number(player?.life ?? (state as any)?.life?.[playerId]);
    if (!Number.isFinite(life)) return null;
    const denominator = fraction[1] === 'half' ? 2 : fraction[1] === 'third' ? 3 : 4;
    const quotient = life / denominator;
    return Math.max(0, fraction[2] === 'down' ? Math.floor(quotient) : Math.ceil(quotient));
  }

  const half = text.match(/^half (?:that player's|their) life total, rounded (down|up)$/);
  if (half) {
    const player = ((state.players || []) as any[]).find((p) => String(p?.id || '').trim() === playerId);
    const life = Number(player?.life ?? (state as any)?.life?.[playerId]);
    if (!Number.isFinite(life)) return null;
    const value = life / 2;
    return Math.max(0, half[1] === 'down' ? Math.floor(value) : Math.ceil(value));
  }

  if (/the number of cards (?:that player|they) owns? in exile/.test(text)) {
    const player = ((state.players || []) as any[]).find((entry) => String(entry?.id || '').trim() === playerId);
    const exile = Array.isArray(player?.exile) ? player.exile : [];
    return exile.filter((card: any) => {
      const owner = String(card?.ownerId ?? card?.owner ?? card?.card?.owner ?? playerId).trim();
      return owner === playerId;
    }).length;
  }

  const putIntoGraveyard = text.match(
    /^the number of (artifacts?|creatures?|permanents?|enchantments?|lands?) they controlled that were put into a graveyard this way$/,
  );
  if (putIntoGraveyard) {
    const head = putIntoGraveyard[1].replace(/s$/, '');
    const moved = Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
    return moved.filter((card: any) => {
      const controller = String(card?.controller || card?.owner || '').trim();
      if (controller && controller !== playerId) return false;
      if (head === 'permanent') return true;
      const typeLine = String(card?.type_line || card?.card?.type_line || card?.typeLine || '').toLowerCase();
      return typeLine.includes(head);
    }).length;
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
