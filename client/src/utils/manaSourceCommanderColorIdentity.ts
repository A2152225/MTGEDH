// client/src/utils/manaSourceCommanderColorIdentity.ts
// Payment-row restriction for "{T}: Add one mana of any color in your commander's color identity."
// (Commander's Sphere, Arcane Signet, Command Tower, Opal Palace, Path of Ancestry, ...).
// The payment UI used to offer all five colors for these sources, so auto-pay could assign a color
// outside the commander's color identity and the server then refused the payment.
// Public entry symbols: getClientCommanderColorIdentity, restrictManaSourcesToCommanderColorIdentity.

import type { ManaColor } from '../../../shared/src';
import type { ManaPaymentSource } from './manaUtils';

const COLOR_ORDER: readonly ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
const COMMANDER_IDENTITY_MANA_RE = /commander(?:'|\u2019)?s?\s+color\s+identity|color\s+identity[^.]*commander/i;

function normalizeSymbols(raw: unknown): ManaColor[] {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split('') : []);
  const out: ManaColor[] = [];
  for (const entry of list) {
    const symbol = String(entry || '').trim().toUpperCase() as ManaColor;
    if (COLOR_ORDER.includes(symbol) && !out.includes(symbol)) out.push(symbol);
  }
  return out;
}

function symbolsInText(text: unknown): ManaColor[] {
  const out: ManaColor[] = [];
  for (const match of String(text || '').matchAll(/\{([^}]+)\}/g)) {
    for (const part of String(match[1] || '').toUpperCase().split('/')) {
      const symbol = part.trim() as ManaColor;
      if (COLOR_ORDER.includes(symbol) && !out.includes(symbol)) out.push(symbol);
    }
  }
  return out;
}

function deriveCommanderCardIdentity(card: any): ManaColor[] {
  if (!card || typeof card !== 'object') return [];
  const faces = Array.isArray(card.card_faces) ? card.card_faces : [];
  const explicit = normalizeSymbols(card.color_identity ?? card.colorIdentity);
  if (explicit.length > 0) return explicit;
  const found = new Set<ManaColor>();
  const add = (symbols: ManaColor[]) => symbols.forEach((s) => found.add(s));
  add(normalizeSymbols(card.colors));
  add(symbolsInText(card.mana_cost));
  add(symbolsInText(card.oracle_text));
  add(normalizeSymbols(card.color_indicator));
  for (const face of faces) {
    add(normalizeSymbols(face?.colors));
    add(normalizeSymbols(face?.color_indicator));
    add(symbolsInText(face?.mana_cost));
    add(symbolsInText(face?.oracle_text));
  }
  return COLOR_ORDER.filter((c) => found.has(c));
}

/**
 * Commander's color identity for one player's command-zone info.
 * Returns null when the commander is unknown (no restriction applied), or [] for a colorless identity.
 */
export function getClientCommanderColorIdentity(commandZoneInfo: any): ManaColor[] | null {
  if (!commandZoneInfo || typeof commandZoneInfo !== 'object') return null;
  const cards = Array.isArray(commandZoneInfo.commanderCards)
    ? commandZoneInfo.commanderCards
    : (Array.isArray(commandZoneInfo.commanders) ? commandZoneInfo.commanders : []);
  const knownCards = cards.filter((card: any) => card && typeof card === 'object');
  if (knownCards.length > 0) {
    const found = new Set<ManaColor>();
    for (const card of knownCards) deriveCommanderCardIdentity(card).forEach((c) => found.add(c));
    return COLOR_ORDER.filter((c) => found.has(c));
  }
  const stored = commandZoneInfo.colorIdentity ?? commandZoneInfo.color_identity;
  if (Array.isArray(stored)) return normalizeSymbols(stored);
  return null;
}

export function isCommanderColorIdentityManaSource(source: Pick<ManaPaymentSource, 'label'> & { description?: string }): boolean {
  return COMMANDER_IDENTITY_MANA_RE.test(String(source?.label || ''))
    || COMMANDER_IDENTITY_MANA_RE.test(String((source as any)?.description || ''));
}

/**
 * Limit commander-identity mana sources to the colors in the commander's color identity.
 * identity === null leaves sources unchanged; a source left with no legal color is dropped
 * (colorless commander identity: these abilities produce no mana).
 */
export function restrictManaSourcesToCommanderColorIdentity(
  sources: ManaPaymentSource[],
  identity: ManaColor[] | null,
): ManaPaymentSource[] {
  if (!Array.isArray(sources)) return [];
  if (identity === null || identity === undefined) return sources;
  const allowed = new Set(normalizeSymbols(identity));
  const result: ManaPaymentSource[] = [];
  for (const source of sources) {
    if (!source || !isCommanderColorIdentityManaSource(source)) {
      result.push(source);
      continue;
    }
    const options = (source.options || []).filter((color) => color === 'C' || allowed.has(color));
    if (!options.some((color) => color !== 'C')) continue;
    result.push({ ...source, options });
  }
  return result;
}
