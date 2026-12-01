/**
 * oracleIRExecutorOptionalAntecedent.ts
 *
 * "Look at the top card of target player's library. If it's a nonland card, you may pay 2 life. If you do,
 * put it into that player's graveyard." (Wand of Denial): when an optional step stops for a player choice,
 * the resumed "if you do" steps run in a new execution that no longer knows which card "it" is. The gap
 * records the looked-at / revealed card ids so the resume can bind them (CR 608.2c).
 *
 * Public entry: lookedAtAntecedentMetadata.
 */
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';

export type LookedAtAntecedentMetadata = {
  readonly antecedentCardIds: readonly string[];
  readonly antecedentLibraryOwnerId?: string;
};

/**
 * Ids of the cards the current execution last revealed, or looked at from the top of a library
 * (look_top records them as lastMovedCards plus lastTopLibraryOwnerId), or null when there are none.
 */
export function lookedAtAntecedentMetadata(ctx: OracleIRExecutionContext): LookedAtAntecedentMetadata | null {
  const revealed = Array.isArray(ctx.lastRevealedCards) ? ctx.lastRevealedCards : [];
  const ownerId = String(ctx.lastTopLibraryOwnerId || '').trim();
  const lookedAt = revealed.length > 0
    ? revealed
    : ownerId && Array.isArray(ctx.lastMovedCards) ? ctx.lastMovedCards : [];
  const ids = lookedAt
    .map((card: { readonly id?: unknown } | null | undefined) => String(card?.id ?? '').trim())
    .filter(Boolean);
  if (ids.length === 0) return null;
  return { antecedentCardIds: ids, ...(ownerId ? { antecedentLibraryOwnerId: ownerId } : {}) };
}
