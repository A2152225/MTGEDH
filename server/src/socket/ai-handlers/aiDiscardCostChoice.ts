/**
 * AI answer for a discard prompt that offers only some cards (an activation cost such as
 * "Discard a land card or Shrine card") or carries a name rule ("three cards with different
 * names", "two nonland cards with the same name"). Keeps the AI's own discard preference order.
 */

const nameKey = (card: any) => String(card?.name || '').split(' // ')[0].trim().toLowerCase();

export function chooseAIDiscardCostCards(
  game: any,
  playerId: string,
  step: any,
  discardCount: number,
  chooseCardsToDiscard: (game: any, playerId: any, count: number) => string[],
): string[] {
  const offered: any[] = step?.discardAbilityAsCost === true && Array.isArray(step?.hand) ? step.hand : [];
  const nameRule = step?.discardNameConstraint;
  if (offered.length === 0 && nameRule !== 'same' && nameRule !== 'different') {
    return chooseCardsToDiscard(game, playerId, discardCount);
  }
  const hand: any[] = Array.isArray(game?.state?.zones?.[playerId]?.hand) ? game.state.zones[playerId].hand : [];
  const pool = offered.length > 0 ? offered : hand;
  const byId = new Map(pool.map((card: any) => [String(card?.id), card]));
  const preferred = (chooseCardsToDiscard(game, playerId, hand.length) || []).map(String).filter((id) => byId.has(id));
  const ordered = [...preferred, ...pool.map((card: any) => String(card?.id)).filter((id) => !preferred.includes(id))];
  if (nameRule === 'same') {
    const groups = new Map<string, string[]>();
    for (const id of ordered) {
      const key = nameKey(byId.get(id));
      if (!key) continue;
      const group = groups.get(key) || [];
      group.push(id);
      groups.set(key, group);
      if (group.length === discardCount) return group;
    }
    return [];
  }
  if (nameRule === 'different') {
    const seen = new Set<string>();
    const chosen: string[] = [];
    for (const id of ordered) {
      const key = nameKey(byId.get(id));
      if (!key || seen.has(key)) continue;
      seen.add(key);
      chosen.push(id);
      if (chosen.length === discardCount) return chosen;
    }
    return [];
  }
  return ordered.slice(0, discardCount);
}
