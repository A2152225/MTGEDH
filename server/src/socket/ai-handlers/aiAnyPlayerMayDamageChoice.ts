/**
 * AI answer to an any_player_may damage punisher (Browbeat, Risk Factor, Vexing Devil): the payment is
 * taking N damage from the source. The controller never volunteers (it wants the printed effect, or
 * cast the punisher); an opponent takes the damage only while it stays comfortably alive.
 */
import type { PlayerID } from "../../../../shared/src/types.js";
import { getAIPlayerLife } from "./aiDeckProfileHandlers.js";

/** Life an AI opponent keeps after taking the punisher damage before it volunteers. */
const PUNISHER_LIFE_FLOOR = 10;

export function chooseAIAnyPlayerMayDamageSelection(
  game: any,
  playerId: PlayerID,
  step: any,
  options: any[],
  resolveOptionId: (option: any) => string,
): { selections: string[]; cancelled: boolean } | null {
  if (step?.oracleIrAnyPlayerMayChoice !== true) return null;
  let payment: any = null;
  try {
    payment = JSON.parse(String(step?.oracleIrAnyPlayerMayPaymentJson || '{}'));
  } catch {
    return null;
  }
  if (String(payment?.kind || '') !== 'damage') return null;
  const amount = Math.max(0, Number(payment?.amount) || 0);
  const ids = options.map(resolveOptionId).filter(Boolean);
  const payId = ids.find((id) => id === String(step?.optionalPaymentPayChoiceId || 'pay')) || 'pay';
  const declineId = ids.find((id) => id === String(step?.optionalPaymentDeclineChoiceId || 'decline')) || 'decline';
  const controllerId = String(step?.oracleIrControllerId || '').trim();
  if (controllerId && controllerId === String(playerId)) return { selections: [declineId], cancelled: true };
  const life = getAIPlayerLife(game, playerId);
  return life - amount >= PUNISHER_LIFE_FLOOR
    ? { selections: [payId], cancelled: false }
    : { selections: [declineId], cancelled: true };
}
