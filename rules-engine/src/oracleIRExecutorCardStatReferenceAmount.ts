/**
 * Generic reference-amount resolver for stats of recently sacrificed, exiled, or chosen cards
 * (e.g., "the sacrificed creature's power", "that creature card's toughness", "its mana value").
 * Extracted to keep oracleIRExecutorResolveQuantity.ts under 40KB.
 */
import type { GameState } from '../../shared/src';
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';

function readNumericStat(obj: any, stat: 'power' | 'toughness' | 'mana_value'): number | null {
  if (!obj || typeof obj !== 'object') return null;
  if (stat === 'mana_value') {
    const explicit = obj?.cmc ?? obj?.manaValue ?? obj?.mana_value ?? obj?.card?.cmc ?? obj?.card?.manaValue ?? obj?.card?.mana_value;
    if (explicit !== undefined && explicit !== null && explicit !== '') {
      const n = Number(explicit);
      if (Number.isFinite(n)) return Math.max(0, Math.floor(n));
    }
    const mv = getCardManaValue(obj?.card && typeof obj.card === 'object' ? obj.card : obj);
    if (typeof mv === 'number' && Number.isFinite(mv)) return Math.max(0, Math.floor(mv));
    return null;
  }
  const raw = obj?.[stat] ?? obj?.['base' + stat[0].toUpperCase() + stat.slice(1)] ?? obj?.card?.[stat];
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
}

export function tryResolveCardStatReferenceAmount(
  state: GameState,
  normalized: string,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastMovedCards?: readonly any[]; readonly lastDiscardedCards?: readonly any[] },
): number | null {
  const sacMatch = normalized.match(/^the sacrificed (?:creature|artifact|enchantment|land|planeswalker|battle|permanent|card)'s (power|toughness|mana value)$/);
  if (sacMatch) {
    const stat = sacMatch[1] === 'mana value' ? 'mana_value' : (sacMatch[1] as 'power' | 'toughness');
    const candidates = [
      ...(Array.isArray((ctx as any).sacrificedPermanents) ? (ctx as any).sacrificedPermanents : []),
      ...(Array.isArray((ctx as any).lastSacrificedPermanents) ? (ctx as any).lastSacrificedPermanents : []),
      ...((ctx as any).sacrificedCostLastKnown ? [(ctx as any).sacrificedCostLastKnown] : []),
      ...((state as any).lastSacrificedPermanent ? [(state as any).lastSacrificedPermanent] : []),
      ...((state as any).lastSacrificedCreature ? [(state as any).lastSacrificedCreature] : []),
    ];
    for (const cand of candidates) {
      const val = readNumericStat(cand, stat);
      if (val !== null) return val;
    }
    return null;
  }

  const cardStatMatch = normalized.match(
    /^(?:that creature card's|that card's|the exiled card's|the chosen card's|its) (power|toughness|mana value)$/,
  );
  if (cardStatMatch) {
    const stat = cardStatMatch[1] === 'mana value' ? 'mana_value' : (cardStatMatch[1] as 'power' | 'toughness');
    const candidates = [
      ...(Array.isArray(runtime?.lastMovedCards) ? runtime!.lastMovedCards : []),
      ...(Array.isArray((ctx as any).lastMovedCards) ? (ctx as any).lastMovedCards : []),
      ...(Array.isArray((ctx as any).lastExiledCards) ? (ctx as any).lastExiledCards : []),
      ...(Array.isArray(runtime?.lastDiscardedCards) ? runtime!.lastDiscardedCards : []),
      ...(Array.isArray((ctx as any).lastDiscardedCards) ? (ctx as any).lastDiscardedCards : []),
      ...(Array.isArray((ctx as any).lastRevealedCards) ? (ctx as any).lastRevealedCards : []),
    ];
    for (const cand of candidates) {
      const val = readNumericStat(cand, stat);
      if (val !== null) return val;
    }
  }

  return null;
}
