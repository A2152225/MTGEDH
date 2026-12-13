/**
 * socket/interaction-handlers/activationResidualSelfCosts.ts
 *
 * Costs that touch only the ability's own source and need no choice (CR 602.2b, 601.2h): "Sacrifice this
 * artifact" / "and sacrifice it", "Exile ... and this creature", "Remove three study counters from this
 * enchantment". The prompt-based cost paths (exile cards from your graveyard, remove counters, ...) used to
 * reject a cost that also had one of these parts ("... with additional non-mana components is not supported
 * yet"). They now strip these parts, carry them on the queued step, and pay them through
 * payDeferredStepActivationCosts when the activation commits, so cancelling a prompt pays nothing.
 *
 * Public entry symbols: ResidualSelfCosts, extractResidualSelfCosts, residualSelfCostLeftover,
 * residualSelfCostError, residualSelfCostStepFields, payResidualSelfCostsNow.
 */

import { payDeferredStepActivationCosts } from "./activationSelfSourceCost.js";

export type ResidualSelfCosts = {
  selfSource?: 'sacrifice' | 'exile' | 'return_to_hand';
  counterRemovals: Array<{ counterType: string; count: number }>;
};

const COUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const SELF = "(?:~|it|this\\s+(?:creature|artifact|enchantment|land|permanent|aura|equipment|vehicle|card)|this)";
const SACRIFICE_SELF_RE = new RegExp("\\b(?:and\\s+)?sacrifice\\s+" + SELF + "(?![a-z])", 'gi');
const EXILE_SELF_RE = new RegExp("\\b(?:exile\\s+" + SELF + "|and\\s+(?:~|this\\s+(?:creature|artifact|enchantment|land|permanent)))(?![a-z])", 'gi');
// "Remove an eon counter from this land and return it to its owner's hand" (Magosi, the Waterveil).
const RETURN_SELF_RE = new RegExp("\\b(?:and\\s+)?return\\s+" + SELF + "\\s+to\\s+(?:its|their)\\s+owner'?s?'?\\s+hands?(?![a-z])", 'gi');
const REMOVE_SELF_COUNTERS_RE = new RegExp(
  "\\b(?:and\\s+)?remove\\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)\\s+([+-]1\\/[+-]1|[a-z]+)\\s+counters?\\s+from\\s+" + SELF + "(?![a-z])",
  'gi',
);

/** Split the source-only parts off a leftover cost text. Returns the text still unhandled. */
export function extractResidualSelfCosts(text: string): { rest: string; costs: ResidualSelfCosts; conflict: boolean } {
  const costs: ResidualSelfCosts = { counterRemovals: [] };
  let conflict = false;
  const setSelf = (kind: 'sacrifice' | 'exile' | 'return_to_hand') => {
    if (costs.selfSource && costs.selfSource !== kind) conflict = true;
    costs.selfSource = kind;
    return ' ';
  };
  let rest = String(text || '');
  rest = rest.replace(REMOVE_SELF_COUNTERS_RE, (_m: string, rawCount: string, rawType: string) => {
    const word = String(rawCount || '').toLowerCase();
    const count = /^\d+$/.test(word) ? Number(word) : (COUNT_WORDS[word] || 0);
    const counterType = String(rawType || '').toLowerCase();
    if (count > 0 && counterType) costs.counterRemovals.push({ counterType, count });
    else conflict = true;
    return ' ';
  });
  rest = rest.replace(SACRIFICE_SELF_RE, () => setSelf('sacrifice'));
  rest = rest.replace(RETURN_SELF_RE, () => setSelf('return_to_hand'));
  rest = rest.replace(EXILE_SELF_RE, () => setSelf('exile'));
  rest = rest.replace(/\band\b/gi, ' ').replace(/[\s,]+/g, ' ').trim();
  return { rest, costs, conflict };
}

/** The part of a leftover cost text that still has no payer ('' when every part is a source-only cost). */
export function residualSelfCostLeftover(text: string): string {
  const parsed = extractResidualSelfCosts(text);
  return parsed.conflict ? String(text || '').trim() : parsed.rest;
}

/**
 * "... from this land and return it to its owner's hand" left in the cost after the remove-counter payer
 * (Magosi, the Waterveil): true when the only unpaid part is returning the source itself to hand.
 */
export function residualReturnSelfToHand(costText: string): boolean {
  const parsed = extractResidualSelfCosts(String(costText || '').replace(/\{[^}]+\}/g, ' '));
  return !parsed.conflict && !parsed.rest && parsed.costs.selfSource === 'return_to_hand' && parsed.costs.counterRemovals.length === 0;
}

/** Can the source still pay these parts? Checked before anything else is paid. */
export function residualSelfCostError(game: any, permanentId: string, costs: ResidualSelfCosts, cardName: string): { code: string; message: string } | null {
  if (!costs.selfSource && costs.counterRemovals.length === 0) return null;
  const battlefield: any[] = Array.isArray(game?.state?.battlefield) ? game.state.battlefield : [];
  const source = battlefield.find((perm: any) => perm && String(perm.id) === String(permanentId));
  if (!source) return { code: 'PERMANENT_NOT_FOUND', message: `Cannot activate ${cardName}: it is no longer on the battlefield.` };
  const short = costs.counterRemovals.find((entry) => Number(source?.counters?.[entry.counterType] || 0) < entry.count);
  if (short) {
    return { code: 'INSUFFICIENT_COUNTERS', message: `Cannot activate ${cardName}: need ${short.count} ${short.counterType} counter(s) on it.` };
  }
  return null;
}

/** Fields payDeferredStepActivationCosts reads off a queued target step. */
export function residualSelfCostStepFields(costs: ResidualSelfCosts | null | undefined): Record<string, any> {
  if (!costs) return {};
  return {
    ...(costs.selfSource ? { deferredSelfSourceCost: costs.selfSource } : {}),
    ...(costs.counterRemovals.length > 0 ? { deferredCounterRemovals: costs.counterRemovals.map((entry) => ({ ...entry })) } : {}),
  };
}

/**
 * Pay the source-only parts now (abilities without targets). Returns what was recorded for the stack item and
 * the replay event (sourceLastKnown, sacrificedPermanentsForCost, exiledSelfForCost, removedCountersForCost).
 */
export function payResidualSelfCostsNow(
  game: any,
  gameId: string,
  controllerId: string,
  permanentId: string,
  costs: ResidualSelfCosts | null | undefined,
  cardName: string,
): { error: { code: string; message: string } | null; paid: Record<string, any> } {
  const holder: Record<string, any> = { playerId: controllerId, ...residualSelfCostStepFields(costs) };
  if (!holder.deferredSelfSourceCost && !holder.deferredCounterRemovals) return { error: null, paid: {} };
  const error = payDeferredStepActivationCosts(game, gameId, controllerId, permanentId, holder, cardName);
  delete holder.playerId;
  return { error, paid: holder };
}
