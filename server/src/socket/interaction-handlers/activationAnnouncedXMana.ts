/**
 * socket/interaction-handlers/activationAnnouncedXMana.ts
 *
 * Mana abilities whose amount is the X announced with the activation (CR 107.3k, 602.2b), e.g. a
 * "Remove X +1/+1 counters from this creature" cost (Haruspex: "Add X mana of any one color.";
 * Kyren Toy: "Add an amount of {C} equal to X plus one."). The announced X used to be ignored, so these
 * abilities produced a default single colorless mana whatever X was.
 *
 * Public entry symbols: resolveAnnouncedXMana.
 */

export type AnnouncedXMana = { color: string; amount: number; requiresColorChoice?: boolean };

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function numberToken(token: string, announcedX: number): number | null {
  const raw = String(token || '').trim().toLowerCase();
  if (raw === 'x') return announcedX;
  if (/^\d+$/.test(raw)) return Number(raw);
  return Object.prototype.hasOwnProperty.call(WORD_NUMBERS, raw) ? WORD_NUMBERS[raw] : null;
}

/**
 * `abilityLine` is the activated ability as printed ("{T}, Remove X +1/+1 counters from this creature: Add X mana of
 * any one color."). Returns null unless the cost announces X and the effect is an X-sized mana production.
 * A zero amount (X = 0) adds no mana: it is reported as colorless 0 so the caller does not fall back to a default mana.
 */
export function resolveAnnouncedXMana(abilityLine: string, announcedX: number | undefined): AnnouncedXMana | null {
  if (typeof announcedX !== 'number' || !Number.isFinite(announcedX) || announcedX < 0) return null;
  const line = String(abilityLine || '').replace(/\s+/g, ' ').trim();
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const cost = line.slice(0, colon).toLowerCase();
  if (!/\bx\b|\{x\}/.test(cost)) return null;
  const effect = line.slice(colon + 1).trim().toLowerCase().replace(/[.\s]+$/, '');

  const anyOne = effect.match(/^add (x|\d+) mana of any one color$/);
  if (anyOne) {
    const amount = numberToken(anyOne[1], announcedX);
    if (amount === null) return null;
    return amount > 0 ? { color: 'any_one_color', amount } : { color: 'C', amount: 0, requiresColorChoice: true };
  }

  const equalTo = effect.match(/^add an amount of \{([wubrgc])\} equal to (x|\d+)(?: plus (\w+))?$/);
  if (equalTo) {
    const base = numberToken(equalTo[2], announcedX);
    const plus = equalTo[3] ? numberToken(equalTo[3], announcedX) : 0;
    if (base === null || plus === null) return null;
    const amount = base + plus;
    return { color: equalTo[1].toUpperCase(), amount, ...(amount === 0 ? { requiresColorChoice: true } : null) };
  }
  return null;
}
