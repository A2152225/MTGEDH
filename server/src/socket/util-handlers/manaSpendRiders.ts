/**
 * Generic consumption of mana-pool spend riders recorded by abilities such as
 * Domri, Chaos Bringer ("Add {R} or {G}. If that mana is spent on a creature spell,
 * it gains riot.") and similar "If that mana is spent on/to cast a <type> spell, ..."
 * clauses.
 */

export type ManaSpendRider = {
  spentOn: string;
  effect: string;
  raw?: string;
};

export type ConsumedManaSpendRidersResult = {
  grantedKeywords: string[];
  gainsHaste: boolean;
  cantBeCountered: boolean;
};

const KNOWN_GRANTED_KEYWORDS = [
  'riot',
  'haste',
  'flash',
  'flying',
  'trample',
  'vigilance',
  'lifelink',
  'deathtouch',
  'first strike',
  'double strike',
  'menace',
  'reach',
  'hexproof',
  'indestructible',
  'cascade',
];

function spellMatchesSpentOn(card: any, spentOnRaw: string): boolean {
  const spentOn = String(spentOnRaw || '').trim().toLowerCase();
  if (!spentOn) return false;
  if (spentOn === 'any' || spentOn === 'spell') return true;
  const typeLine = String(card?.type_line || '').toLowerCase();
  const colors: string[] = Array.isArray(card?.colors) ? card.colors : [];
  if (spentOn === 'multicolored') return colors.length >= 2;
  if (spentOn === 'monocolored') return colors.length === 1;
  if (spentOn === 'colorless') return colors.length === 0;
  // Support "instant or sorcery" / "artifact or creature" disjuncts
  const disjuncts = spentOn.split(/\s+(?:or|and\/or)\s+|\s*,\s*/).map((s) => s.trim()).filter(Boolean);
  return disjuncts.some((part) => {
    const words = part.split(/\s+/).filter(Boolean);
    return words.length > 0 && words.every((w) => {
      if (w.startsWith('non')) {
        const base = w.replace(/^non-?/, '');
        return base ? !new RegExp('\\b' + base.replace(/[^a-z0-9]/g, '') + '\\b').test(typeLine) : true;
      }
      return new RegExp('\\b' + w.replace(/[^a-z0-9]/g, '') + '\\b').test(typeLine);
    });
  });
}

function extractRiderEffects(effectRaw: string): { keywords: string[]; cantBeCountered: boolean } {
  const lower = String(effectRaw || '').trim().toLowerCase();
  const keywords: string[] = [];
  for (const kw of KNOWN_GRANTED_KEYWORDS) {
    if (new RegExp('\\b(?:gains?|has|have)\\s+(?:[^.]*\\b)?' + kw.replace(/\s+/g, '\\s+') + '\\b').test(lower)) {
      keywords.push(kw);
    }
  }
  const cantBeCountered = /\bcan(?:'|’)?t be countered\b/.test(lower);
  return { keywords, cantBeCountered };
}

/**
 * Consume any mana-spend riders on `pool.manaSpendRiders` that apply to `card`
 * when at least 1 mana was spent to cast it.
 */
export function consumeManaSpendRidersForSpell(
  pool: any,
  card: any,
  manaSpentTotal: number,
): ConsumedManaSpendRidersResult {
  const empty: ConsumedManaSpendRidersResult = { grantedKeywords: [], gainsHaste: false, cantBeCountered: false };
  if (!pool || typeof pool !== 'object' || !Array.isArray(pool.manaSpendRiders) || pool.manaSpendRiders.length === 0) {
    return empty;
  }
  if (!Number.isFinite(manaSpentTotal) || manaSpentTotal <= 0) {
    return empty;
  }

  const remaining: ManaSpendRider[] = [];
  const grantedSet = new Set<string>();
  let gainsHaste = false;
  let cantBeCountered = false;

  for (const rider of pool.manaSpendRiders as ManaSpendRider[]) {
    if (!rider || !spellMatchesSpentOn(card, rider.spentOn)) {
      remaining.push(rider);
      continue;
    }
    const parsed = extractRiderEffects(rider.effect);
    for (const kw of parsed.keywords) {
      grantedSet.add(kw);
      if (kw === 'haste') gainsHaste = true;
    }
    if (parsed.cantBeCountered) cantBeCountered = true;
  }

  pool.manaSpendRiders = remaining;
  return {
    grantedKeywords: Array.from(grantedSet),
    gainsHaste,
    cantBeCountered,
  };
}
