/**
 * socket/interaction-handlers/activationPayXEnergyManaPayment.ts
 *
 * The mana and {T} parts of a "Pay X {E}" activation (Sphinx of the Revelation: "{W}{U}{U}, {T},
 * Pay X {E}: Draw X cards."; HELIOS One: "{3}, {T}, Pay X {E}, Sacrifice this land: ..."). They are
 * paid with the rest of the cost once X and every choice are known (CR 601.2g-h / 602.2b), from the
 * floating pool. The pool debit and the tap are persisted as removeManaFromPool / permanent_tapped
 * events so replay rebuilds them; a refund record taken before paying lets a later failure undo them.
 * Public entry symbols: payXEnergyManaParts, payPayXEnergyManaAndTap.
 */

import { captureActivationCostRefund, type ActivationCostRefundRecord } from "../../state/modules/activationCostRefund.js";
import { persistResolutionPaymentManaMutations } from "../resolutionPaymentManaUtils.js";
import { payAbilityManaCostFromPool } from "../util.js";

const MANA_SYMBOL_RE = /\{(?:[WUBRGC]|\d+)\}/gi;

/** Mana symbols of the cost (no X, hybrid or Phyrexian), whether {T} is in it, and the cost text left over. */
export function payXEnergyManaParts(costText: string): { manaCost: string; tap: boolean; rest: string } | null {
  const cost = String(costText || '');
  if (/\{[^}]*\/[^}]*\}|\{X\}/i.test(cost)) return null;
  const manaCost = (cost.match(MANA_SYMBOL_RE) || []).map((s) => s.toUpperCase()).join('');
  const tap = /\{T\}/i.test(cost);
  const rest = cost.replace(MANA_SYMBOL_RE, ' ').replace(/\{T\}/gi, ' ');
  return { manaCost, tap, rest };
}

function poolSnapshot(state: any, pid: string): Record<string, number> {
  const pool = state?.manaPool?.[pid] || {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(pool)) if (typeof value === 'number') out[key] = value;
  return out;
}

/**
 * Pays the mana and taps the source. Returns the refund record (taken before anything was paid)
 * or an error; on error nothing is paid.
 */
export function payPayXEnergyManaAndTap(
  game: any,
  pid: string,
  permanentId: string,
  manaCost: string,
  tap: boolean,
  cardName: string,
): { refund: ActivationCostRefundRecord | null } | { error: { code: string; message: string } } {
  const state = game?.state;
  const battlefield: any[] = Array.isArray(state?.battlefield) ? state.battlefield : [];
  const source = battlefield.find((perm: any) => perm && String(perm.id) === String(permanentId));
  if (!source) return { error: { code: 'PERMANENT_NOT_FOUND', message: 'Permanent no longer on battlefield' } };
  if (tap && source.tapped) return { error: { code: 'ALREADY_TAPPED', message: `${cardName} is already tapped.` } };
  if (!manaCost && !tap) return { refund: null };
  const refund = captureActivationCostRefund(state, pid, String(permanentId), []);
  const before = poolSnapshot(state, pid);
  if (manaCost) {
    const paid = payAbilityManaCostFromPool(state, pid, manaCost, source, '[payXEnergyActivation]');
    if (!paid.ok) {
      if (state.manaPool?.[pid]) Object.assign(state.manaPool[pid], before);
      return { error: { code: 'INSUFFICIENT_MANA', message: `${cardName}: ${(paid as any).error || `you can't pay ${manaCost}.`} Nothing was paid.` } };
    }
  }
  if (tap) source.tapped = true;
  const after = poolSnapshot(state, pid);
  const delta: Record<string, number> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const diff = Number(after[key] || 0) - Number(before[key] || 0);
    if (diff !== 0) delta[key] = diff;
  }
  persistResolutionPaymentManaMutations(game, pid, tap ? [String(permanentId)] : [], delta);
  return { refund };
}
