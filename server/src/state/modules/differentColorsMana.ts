// server/src/state/modules/differentColorsMana.ts
// Origin parent: server/src/socket/interaction-handlers/interactionActivateGenericMana.ts
// Cluster moved: "Add N mana of different colors" (Interplanar Beacon, Firemind Vessel).
// Public entry symbols: parseDifferentColorsManaAmount, buildDifferentColorsManaChoiceFields.

import { parseManaSpendRestrictionFromOracle } from './mana-abilities-handlers/manaAbilityColorRestrictionUtils.js';

const COLOR_CODES = ['W', 'U', 'B', 'R', 'G'] as const;

const SPELLED_AMOUNTS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

export type DifferentColorsManaChoiceFields = {
  selectionKind: 'distribution';
  description: string;
  totalAmount: number;
  allowedColors: string[];
  availableColors: string[];
  requireDistinctColors: true;
  manaRestriction?: string;
  manaRestrictedTo?: string;
};

/** "Add two mana of different colors" → 2. One color repeated is not this ability. */
export function parseDifferentColorsManaAmount(text: string): number | null {
  const match = String(text || '').match(
    /\badd\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+mana\s+of\s+different\s+colou?rs\b/i,
  );
  if (!match) return null;
  const raw = String(match[1] || '').trim().toLowerCase();
  if (raw === 'a' || raw === 'an') return 1;
  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return SPELLED_AMOUNTS[raw] ?? null;
}

/**
 * Distribution prompt for N mana that must be N different colors.
 * The spend restriction is read from this ability's text, not the rest of the card.
 */
export function buildDifferentColorsManaChoiceFields(
  text: string,
  cardName: string,
): DifferentColorsManaChoiceFields | null {
  const totalAmount = parseDifferentColorsManaAmount(text);
  if (!totalAmount || totalAmount < 2) return null;
  const restriction = parseManaSpendRestrictionFromOracle(text);
  const name = String(cardName || 'Mana');
  return {
    selectionKind: 'distribution',
    description: `Choose ${totalAmount} different colors for ${name}.`,
    totalAmount,
    allowedColors: [...COLOR_CODES],
    availableColors: [...COLOR_CODES],
    requireDistinctColors: true,
    ...(restriction?.restriction ? { manaRestriction: restriction.restriction } : {}),
    ...(restriction?.restrictedTo ? { manaRestrictedTo: restriction.restrictedTo } : {}),
  };
}
