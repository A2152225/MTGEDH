/**
 * rules-engine/src/oracleIRExecutorThatNonlandCardCounterTarget.ts
 *
 * Cluster: "exile cards from the top of your library until you exile a nonland card. Put N <kind> counters
 * on that card" (Kang Prime and the suspend-until family). The exile records every card it exiled, lands
 * included, as lastMovedCards, so "that card" (the nonland card that stopped the exile) is ambiguous.
 * When the counter target is "that card" and the moved cards hold exactly one nonland card among several,
 * the moved-card list handed to the counter step is narrowed to that nonland card.
 * Generic: keyed on the step shape, never a card name.
 * Public: narrowMovedCardsToThatNonlandCard
 */
type Runtime = {
  readonly lastMovedCards?: readonly any[];
  readonly [key: string]: unknown;
};

function cardOf(entry: any): any {
  return entry?.card && typeof entry.card === 'object' ? entry.card : entry;
}

function isLand(entry: any): boolean {
  const card = cardOf(entry);
  const typeLine = String(card?.type_line || card?.typeLine || card?.card?.type_line || '').toLowerCase();
  return /\bland\b/.test(typeLine);
}

export function narrowMovedCardsToThatNonlandCard<T extends Runtime>(step: any, runtime: T): T | null {
  if (String(step?.kind || '') !== 'add_counter') return null;
  const targetText = String(step?.target?.text || step?.target?.raw || '').trim().toLowerCase();
  if (targetText !== 'that card') return null;
  const moved = Array.isArray(runtime?.lastMovedCards) ? runtime.lastMovedCards : [];
  if (moved.length < 2) return null;
  const nonlands = moved.filter((entry) => !isLand(entry));
  if (nonlands.length !== 1) return null;
  return { ...runtime, lastMovedCards: [nonlands[0]] };
}
