/**
 * socket/interaction-handlers/activationExiledThisWayX.ts
 *
 * "Exile one or more creature cards from your graveyard: Create a tapped X/X black Zombie Horror creature token, where X
 * is twice the number of cards exiled this way." (Corpseweft): X is fixed by the cost, so it is known once the cards are
 * exiled (CR 601.2h / 602.2b) and rides on the ability as its xValue.
 * Public entry symbols: xFromCostExiledCount.
 */

const MULTIPLIERS: Record<string, number> = { twice: 2, 'two times': 2, 'three times': 3, thrice: 3, 'four times': 4 };

/** X for "where X is [twice] the number of [creature] cards exiled this way"; undefined when the text has no such X. */
export function xFromCostExiledCount(abilityText: unknown, exiledCount: number): number | undefined {
  const m = String(abilityText || '').match(/\bwhere\s+x\s+is\s+(?:(twice|thrice|two\s+times|three\s+times|four\s+times)\s+)?the\s+number\s+of\s+(?:[a-z]+\s+)?cards\s+exiled\s+this\s+way\b/i);
  if (!m) return undefined;
  const multiplier = m[1] ? (MULTIPLIERS[m[1].toLowerCase().replace(/\s+/g, ' ')] || 1) : 1;
  return Math.max(0, Math.floor(Number(exiledCount) || 0)) * multiplier;
}
