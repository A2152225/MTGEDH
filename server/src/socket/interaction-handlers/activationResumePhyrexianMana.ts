/**
 * socket/interaction-handlers/activationResumePhyrexianMana.ts
 *
 * AM-42: Phyrexian mana ({B/P}, {R/P}) in the mana part of an activation cost that finishes after a cost
 * prompt (discard, exile from hand / graveyard, tap-other, return-to-hand) used to be rejected as
 * UNSUPPORTED_COST ("Unsupported activation cost ({1}{r/p}{r/p})", Solphim / Drivnod, Carnage Dominus).
 *
 * resolveResumeActivationMana turns the Phyrexian symbols into plain mana (paid from the pool) or life;
 * payResumePhyrexianLife pays that life once the mana payment succeeded.
 */
import { payPhyrexianActivationLife, planPhyrexianActivationCostPayment } from "./activationUnsupportedCostFamilies.js";

export type ResumeManaResolution =
  | { ok: true; manaOnly: string; phyrexianLife: number }
  | { ok: false; code: string; message: string };

export function resolveResumeActivationMana(state: any, playerId: string, manaOnly: string): ResumeManaResolution {
  const plan = planPhyrexianActivationCostPayment(state, playerId, manaOnly);
  if (plan.ok === false) return { ok: false, code: plan.code, message: plan.message };
  return { ok: true, manaOnly: plan.manaCost, phyrexianLife: plan.life };
}

export function payResumePhyrexianLife(game: any, playerId: string, life: number, sourceName: string): void {
  payPhyrexianActivationLife(game, playerId, life, sourceName);
}
