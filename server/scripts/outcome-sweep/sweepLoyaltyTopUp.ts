/**
 * Outcome sweep planeswalker loyalty seeding: the sweep activates every loyalty ability of a
 * planeswalker in printed order on the same permanent (the per-turn limit is cleared between phases),
 * so a later minus ability or ultimate often finds fewer loyalty counters than its cost and is rejected
 * with INSUFFICIENT_LOYALTY before its effect is ever exercised. Right before a minus loyalty ability
 * (-N / −N / -X / −X) the permanent's loyalty is topped up to the cost plus one, so the ability can be
 * paid and the planeswalker stays on the battlefield. +N, +X and 0 loyalty abilities are left alone.
 */
const MINUS_LOYALTY_COST_RE = /^\[\s*[\u2212\u2013\u2014-]\s*(\d+|[xX])\s*\]$|^[\u2212\u2013\u2014-]\s*(\d+|[xX])$/;
/** A loyalty cost as the sweep sees it on the activated ability ("+1", "0", "−2", "[−X]"). */
const LOYALTY_COST_RE = /^\[?\s*[+\u2212\u2013\u2014-]?\s*(?:\d+|[xX])\s*\]?$/;
/** interactionActivatePlaneswalker's loyalty-line pattern, in printed order. */
const PW_LOYALTY_LINE_RE = /^\[?([+\u2212\u2013\u2014-]?(?:\d+|[Xx]))\]?:\s*(.+)/gm;
/** Loyalty the sweep's X_VALUE_SELECTION answer removes for a −X ability (sweepResponder answers X = 1). */
const MINUS_X_LOYALTY = 1;

/**
 * Loyalty a minus loyalty ability needs before it is activated: |N| + 1 for −N, 2 for −X.
 * Undefined when the cost is not a minus loyalty cost.
 */
export function minusLoyaltyTopUpTarget(ability: { cost?: string; fullText?: string }): number | undefined {
  const cost = String(ability.cost || String(ability.fullText || '').split(':')[0] || '').trim();
  const match = MINUS_LOYALTY_COST_RE.exec(cost);
  if (!match) return undefined;
  const amount = match[1] ?? match[2];
  const needed = /^x$/i.test(amount) ? MINUS_X_LOYALTY : Number.parseInt(amount, 10);
  if (!Number.isFinite(needed) || needed <= 0) return undefined;
  return needed + 1;
}

/**
 * Loyalty costs of the lines interactionActivatePlaneswalker enumerates for this permanent. The sweep
 * activates with the generic <card>-ability-N id, and that handler indexes N into these loyalty lines,
 * not into the sweep's extracted ability list, so a quoted granted ability listed first (Tyvar Kell,
 * Wrenn and Realmbreaker) shifts which loyalty line N really activates.
 */
function serverLoyaltyCosts(perm: any): string[] {
  const costs: string[] = [];
  const oracle = String(perm.card?.oracle_text || '');
  const re = new RegExp(PW_LOYALTY_LINE_RE.source, 'gm');
  let match: RegExpExecArray | null;
  while ((match = re.exec(oracle)) !== null) costs.push(match[1].replace(/[\u2212\u2013\u2014]/g, '-'));
  return costs;
}

/**
 * Ability id for a planeswalker loyalty ability. The server resolves "<card>-ability-N" for a loyalty
 * line by indexing N into the permanent's loyalty lines (interactionActivatePlaneswalker), while the
 * sweep's extracted ability list also contains non-loyalty activated abilities: quoted granted
 * abilities ("Elves you control have \"{T}: Add {B}.\"", Tyvar Kell, Wrenn and Realmbreaker), ninjutsu
 * (Kaito, Bane of Nightmares) and similar. Those shift every later loyalty ability off by one, so the
 * sweep sends the client/AI id "pw-ability-K", where K is the loyalty ability's position among the
 * loyalty lines, which the server indexes directly. Undefined for non-planeswalkers and for
 * non-loyalty abilities, which keep the generic id.
 */
export function planeswalkerLoyaltyAbilityId(
  perm: any,
  abilities: ReadonlyArray<{ cost?: string; fullText?: string }>,
  index: number,
): string | undefined {
  if (!perm || !Array.isArray(abilities) || index < 0 || index >= abilities.length) return undefined;
  const typeLine = String(perm.card?.type_line || perm.type_line || '');
  if (!/\bplaneswalker\b/i.test(typeLine)) return undefined;
  const isLoyalty = (ability: { cost?: string; fullText?: string } | undefined) =>
    LOYALTY_COST_RE.test(String(ability?.cost || String(ability?.fullText || '').split(':')[0] || '').trim());
  if (!isLoyalty(abilities[index])) return undefined;
  let loyaltyIndex = 0;
  for (let i = 0; i < index; i++) if (isLoyalty(abilities[i])) loyaltyIndex++;
  return `pw-ability-${loyaltyIndex}`;
}

/**
 * Tops up a planeswalker's loyalty counters (counters.loyalty and the loyalty mirror, the two fields
 * interactionActivatePlaneswalker reads) when a minus loyalty ability would otherwise be rejected.
 * Returns a phase note such as "loyalty_topped_up:2->7", or undefined when nothing changed.
 */
export function topUpLoyaltyForMinusAbility(
  perm: any,
  ability: { cost?: string; fullText?: string },
  index?: number,
): string | undefined {
  if (!perm) return undefined;
  const typeLine = String(perm.card?.type_line || perm.type_line || '');
  if (!/\bplaneswalker\b/i.test(typeLine)) return undefined;
  const activatedCost = String(ability.cost || String(ability.fullText || '').split(':')[0] || '').trim();
  if (!LOYALTY_COST_RE.test(activatedCost)) return undefined;
  // Top up for the loyalty line the server will actually activate for this id, falling back to the text.
  const serverCosts = typeof index === 'number' ? serverLoyaltyCosts(perm) : [];
  const serverCost = typeof index === 'number' && index >= 0 && index < serverCosts.length ? serverCosts[index] : undefined;
  const target = minusLoyaltyTopUpTarget(serverCost !== undefined ? { cost: serverCost } : ability);
  if (target === undefined) return undefined;
  const current = Number(perm.counters?.loyalty || perm.loyalty || 0) || 0;
  if (current >= target) return undefined;
  if (!perm.counters || typeof perm.counters !== 'object') perm.counters = {};
  perm.counters.loyalty = target;
  perm.loyalty = target;
  return `loyalty_topped_up:${current}->${target}`;
}
