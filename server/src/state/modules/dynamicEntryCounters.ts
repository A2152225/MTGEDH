/**
 * server/src/state/modules/dynamicEntryCounters.ts
 *
 * Generic state-aware "enters with counters" replacement effects (CR 614.1c / 614.12)
 * evaluated during permanent spell resolution BEFORE state-based actions run.
 *
 * Public entry symbols:
 *   - computeDynamicEntryCounters
 *   - applyAsEntersOtherPermanentCounters
 */

export interface DynamicEntryCountersInput {
  state: any;
  controller: string;
  card: any;
  stackItem?: any;
  xValue?: number;
  rng?: () => number;
}

function normalizeOracleForSelf(card: any, fallbackOracleText?: string): string {
  const rawName = String(card?.name || '').trim().toLowerCase();
  let text = String(card?.oracle_text || fallbackOracleText || '').toLowerCase();
  for (const nm of [rawName, rawName.split(',')[0].trim()]) {
    if (nm.length >= 3) {
      text = text.split(nm).join('~');
    }
  }
  return text;
}

function numericCardPower(card: any): number {
  const raw = card?.power ?? card?.basePower;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function permanentPower(perm: any): number {
  const base = Number(perm?.basePower ?? perm?.card?.power ?? 0);
  const plus = Number(perm?.counters?.['+1/+1'] || 0);
  const minus = Number(perm?.counters?.['-1/-1'] || 0);
  return (Number.isFinite(base) ? base : 0) + plus - minus;
}

function permanentToughness(perm: any): number {
  const base = Number(perm?.baseToughness ?? perm?.card?.toughness ?? 0);
  const plus = Number(perm?.counters?.['+1/+1'] || 0);
  const minus = Number(perm?.counters?.['-1/-1'] || 0);
  return (Number.isFinite(base) ? base : 0) + plus - minus;
}

function cardManaValueNumber(card: any): number {
  const cmc = Number(card?.cmc ?? card?.mana_value);
  if (Number.isFinite(cmc) && cmc >= 0) return cmc;
  return 0;
}

function allGraveyardCards(state: any): any[] {
  const zones = state?.zones || {};
  const out: any[] = [];
  for (const z of Object.values(zones) as any[]) {
    if (Array.isArray(z?.graveyard)) {
      for (const c of z.graveyard) if (c) out.push(c);
    }
  }
  return out;
}

function playerGraveyardCards(state: any, playerId: string): any[] {
  const gy = state?.zones?.[playerId]?.graveyard;
  return Array.isArray(gy) ? gy.filter(Boolean) : [];
}

function evaluateDynamicCountExpression(exprRaw: string, state: any, controller: string): number | null {
  const expr = String(exprRaw || '')
    .trim()
    .replace(/\.+$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const battlefield: any[] = Array.isArray(state?.battlefield) ? state.battlefield.filter(Boolean) : [];
  const isCreature = (p: any) => String(p?.card?.type_line || p?.type_line || '').toLowerCase().includes('creature');
  const isLand = (p: any) => String(p?.card?.type_line || p?.type_line || '').toLowerCase().includes('land');
  const isInstantOrSorcery = (c: any) => {
    const tl = String(c?.type_line || '').toLowerCase();
    return tl.includes('instant') || tl.includes('sorcery');
  };

  if (expr === 'the number of lands you control') {
    return battlefield.filter((p) => String(p.controller) === String(controller) && isLand(p)).length;
  }
  if (expr === 'the number of tapped lands on the battlefield') {
    return battlefield.filter((p) => isLand(p) && Boolean(p.tapped)).length;
  }
  if (expr === 'the number of other creatures on the battlefield' || expr === 'the number of creatures on the battlefield') {
    return battlefield.filter((p) => isCreature(p)).length;
  }
  if (expr === 'the number of other creatures you control' || expr === 'the number of creatures you control') {
    return battlefield.filter((p) => String(p.controller) === String(controller) && isCreature(p)).length;
  }
  if (expr === 'the number of creature cards in all graveyards') {
    return allGraveyardCards(state).filter((c) => String(c?.type_line || '').toLowerCase().includes('creature')).length;
  }
  if (expr === 'the number of creature cards in your graveyard') {
    return playerGraveyardCards(state, controller).filter((c) => String(c?.type_line || '').toLowerCase().includes('creature')).length;
  }
  if (expr === 'the number of instant and sorcery cards in all graveyards') {
    return allGraveyardCards(state).filter(isInstantOrSorcery).length;
  }
  if (expr === 'the number of instant and sorcery cards in your graveyard') {
    return playerGraveyardCards(state, controller).filter(isInstantOrSorcery).length;
  }
  if (expr === 'the total mana value of instant and sorcery cards in your graveyard') {
    return playerGraveyardCards(state, controller)
      .filter(isInstantOrSorcery)
      .reduce((sum, c) => sum + cardManaValueNumber(c), 0);
  }
  if (expr === 'the greatest power among creatures you control and creature cards in your graveyard') {
    let best = 0;
    for (const p of battlefield) {
      if (String(p.controller) === String(controller) && isCreature(p)) {
        best = Math.max(best, permanentPower(p));
      }
    }
    for (const c of playerGraveyardCards(state, controller)) {
      if (String(c?.type_line || '').toLowerCase().includes('creature')) {
        best = Math.max(best, numericCardPower(c));
      }
    }
    return best;
  }
  if (expr === 'the total toughness of other creatures you control' || expr === 'the total toughness of creatures you control') {
    return battlefield
      .filter((p) => String(p.controller) === String(controller) && isCreature(p))
      .reduce((sum, p) => sum + Math.max(0, permanentToughness(p)), 0);
  }
  if (expr === "the total number of cards in all players' hands" || expr === 'the number of cards in all hands') {
    const zones = state?.zones || {};
    let total = 0;
    for (const z of Object.values(zones) as any[]) {
      if (Array.isArray(z?.hand)) total += z.hand.length;
    }
    return total;
  }
  return null;
}

export function computeDynamicEntryCounters(input: DynamicEntryCountersInput): Record<string, number> {
  const { state, controller, card, stackItem, rng } = input;
  const counters: Record<string, number> = {};
  if (!card) return counters;

  const oracle = normalizeOracleForSelf(card);
  const typeLine = String(card?.type_line || '').toLowerCase();
  const isCreature = typeLine.includes('creature');
  const isPlaneswalker = typeLine.includes('planeswalker');
  const xValRaw = input.xValue ?? Number((stackItem as any)?.xValue ?? (card as any)?.xValue);
  const xVal = Number.isFinite(xValRaw) ? Math.max(0, Math.floor(Number(xValRaw))) : 0;

  // 1. X-loyalty planeswalkers (e.g. Nissa, Steward of Elements)
  if (isPlaneswalker && String(card?.loyalty || '').trim().toUpperCase() === 'X' && xVal > 0) {
    counters.loyalty = Math.max(counters.loyalty || 0, xVal);
  }

  // 2. "enters with twice X <type> counters on it" (Banquet Guests, Primo, the Unbounded)
  const twiceXMatch = oracle.match(
    /(?:~|this (?:creature|permanent|artifact|enchantment|planeswalker|land))\s+enters(?: the battlefield)? with twice x\s+([+\-\d/]+|\w+)\s+counters?/,
  );
  if (twiceXMatch && xVal > 0) {
    const ct = twiceXMatch[1].trim();
    counters[ct] = (counters[ct] || 0) + 2 * xVal;
  }

  // 3. "enters with a number of <type> counters on it equal to the amount of mana spent to cast it"
  // (Gyrus, Kurbis, Marath, Verazol, etc.)
  const manaSpentMatch = oracle.match(
    /(?:~|this (?:creature|permanent|artifact|enchantment|planeswalker|land))\s+enters(?: the battlefield)? with (?:a number of\s+)?([+\-\d/]+|\w+)\s+counters?(?:\s+on (?:it|him|her|them))?\s+equal to the (?:total )?amount of mana spent to cast (?:it|this spell)/,
  );
  if (manaSpentMatch) {
    const ct = manaSpentMatch[1].trim();
    const spentRaw = Number((stackItem as any)?.manaSpentTotal ?? (card as any)?.manaSpentTotal);
    const spent = Number.isFinite(spentRaw) && spentRaw > 0
      ? Math.floor(spentRaw)
      : Math.max(0, Math.floor(cardManaValueNumber(card) + xVal));
    if (spent > 0) {
      counters[ct] = (counters[ct] || 0) + spent;
    }
  }

  // 4. Sunburst (Spinal Parasite, Engineered Explosives, etc.)
  if (/\bsunburst\b/.test(oracle)) {
    const rawColors = Array.isArray((stackItem as any)?.manaSpentColors)
      ? (stackItem as any).manaSpentColors
      : (Array.isArray((card as any)?.manaSpentColors) ? (card as any).manaSpentColors : []);
    const distinctColors = new Set(
      rawColors
        .map((c: any) => String(c || '').toUpperCase())
        .filter((c: string) => ['W', 'U', 'B', 'R', 'G', 'WHITE', 'BLUE', 'BLACK', 'RED', 'GREEN'].includes(c)),
    );
    if (distinctColors.size > 0) {
      const ct = isCreature ? '+1/+1' : 'charge';
      counters[ct] = (counters[ct] || 0) + distinctColors.size;
    }
  }

  // 5. "As this creature enters, roll X dN. It enters with a number of <type> counters on it equal to the total of those results."
  // (Neverwinter Hydra)
  const rollXMatch = oracle.match(
    /as (?:~|this creature) enters(?: the battlefield)?,?\s*roll x d(\d+)\.\s*(?:it|~|this creature) enters(?: the battlefield)? with a number of ([+\-\d/]+|\w+) counters?(?:\s+on it)? equal to the total of those results/,
  );
  if (rollXMatch && xVal > 0) {
    const sides = Math.max(2, Number.parseInt(rollXMatch[1], 10) || 6);
    const ct = rollXMatch[2].trim();
    const rand = typeof rng === 'function' ? rng : Math.random;
    let total = 0;
    for (let i = 0; i < xVal; i++) {
      total += 1 + Math.floor(rand() * sides);
    }
    if (total > 0) {
      counters[ct] = (counters[ct] || 0) + total;
    }
  }

  // 6. Generic "enters with X <type> counters on it, where X is <expr>"
  //    or "enters with a number of <type> counters on it/him/her equal to <expr>"
  const dynamicPattern =
    /(?:~|this (?:creature|permanent|artifact|enchantment|planeswalker|land))\s+enters(?: the battlefield)? with (?:x|a number of)\s+([+\-\d/]+|\w+)\s+counters?(?:\s+on (?:it|him|her|them))?(?:,\s*where x is|\s+equal to)\s+([^.\n]+)/g;
  let m: RegExpExecArray | null;
  while ((m = dynamicPattern.exec(oracle)) !== null) {
    const ct = m[1].trim();
    const expr = m[2].trim();
    const val = evaluateDynamicCountExpression(expr, state, controller);
    if (val !== null && val > 0) {
      counters[ct] = Math.max(counters[ct] || 0, val);
    }
  }

  return counters;
}

/**
 * Handles "As this creature enters, put a <counterType> counter on a(n) <permanentType> you control"
 * (e.g. Phylactery Lich) so state triggers checking for that counter see it immediately upon entry.
 */
export function applyAsEntersOtherPermanentCounters(
  state: any,
  controller: string,
  card: any,
  enteringPermanentId?: string,
): boolean {
  if (!state || !card) return false;
  const oracle = normalizeOracleForSelf(card);
  const match = oracle.match(
    /as (?:~|this (?:creature|permanent|artifact|enchantment)) enters(?: the battlefield)?,?\s*put (?:a|an|one)\s+([a-z0-9+\-/]+)\s+counter on an?\s+([a-z]+)\s+you control/,
  );
  if (!match) return false;
  const counterType = match[1].trim();
  const targetType = match[2].trim().toLowerCase();
  const battlefield: any[] = Array.isArray(state.battlefield) ? state.battlefield : [];
  const candidate = battlefield.find(
    (p: any) =>
      p
      && String(p.id || '') !== String(enteringPermanentId || '')
      && String(p.controller || '') === String(controller)
      && String(p.card?.type_line || p.type_line || '').toLowerCase().includes(targetType),
  );
  if (!candidate) return false;
  candidate.counters = candidate.counters || {};
  candidate.counters[counterType] = (Number(candidate.counters[counterType]) || 0) + 1;
  return true;
}
