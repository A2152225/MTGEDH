/**
 * socket/interaction-handlers/activationDeferredLifePayment.ts
 *
 * "Pay N life" activation costs are validated up front and paid once the activation commits (CR 602.2b/602.2h; a player
 * can pay life only if their life total is at least that much, CR 119.4). The generic stack path paid it in the trailing
 * persist step; the library-search (tutor) path returns before that step and never paid it, so "{T}, Pay 2 life: Search your
 * library ..." was free. Both paths now share this helper.
 *
 * Public entry symbols: lifePaymentShortfall, applyDeferredLifePayment.
 */

import { payLifeAmount } from "../../state/modules/batch97PayLife.js";

/** Why `amount` life cannot be paid right now (null when it can). */
export function lifePaymentShortfall(game: any, playerId: string, amount: number): string | null {
  const owed = Math.max(0, Math.floor(Number(amount) || 0));
  if (owed <= 0) return null;
  const life = Number(game?.state?.life?.[playerId] ?? 40);
  if (!Number.isFinite(life) || life < owed) {
    return `need to pay ${owed} life, but you only have ${Number.isFinite(life) ? life : 0}.`;
  }
  return null;
}

/** Pays the committed life cost (replacement effects apply) and returns the amount recorded as the cost. */
export function applyDeferredLifePayment(game: any, gameId: string, playerId: string, amount: number, isManaAbility: boolean): number {
  const paidLife = Math.max(0, Number(amount || 0));
  if (paidLife <= 0) return 0;
  try {
    const paid = payLifeAmount(game.state, String(playerId), paidLife, {
      forSpellOrNonManaAbility: isManaAbility !== true,
      isManaAbility: isManaAbility === true,
      skipReplacementOrder: true,
      ctx: { state: game.state, gameId, isReplaying: Boolean((game as any).isReplaying) },
    });
    if (paid.paid && !paid.replaced) {
      (game.state as any).lifeLostThisTurn = (game.state as any).lifeLostThisTurn || {};
      (game.state as any).lifeLostThisTurn[String(playerId)] =
        Number((game.state as any).lifeLostThisTurn[String(playerId)] || 0) + paidLife;
    }
  } catch {
    // best-effort only
  }
  return paidLife;
}
