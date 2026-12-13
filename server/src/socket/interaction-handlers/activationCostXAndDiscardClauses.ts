/**
 * socket/interaction-handlers/activationCostXAndDiscardClauses.ts
 *
 * Generic activation-cost helpers shared by the cost prompts, the discard response and the
 * activation resume paths.
 *
 * - X (CR 601.2b / 602.2b): X is announced with the activation, so cost steps carry it as
 *   `xValue` and every later stage substitutes it into the cost and effect text before mana is
 *   validated or paid (Alexi, Zephyr Mage; Fiend Artisan; Knollspine Invocation).
 * - Discard clauses beyond "Discard N [type] card(s)": "Discard N card(s) with mana value X|N"
 *   and "Discard your hand" (Bomat Courier, Connecting the Dots).
 *
 * Public entry symbols: readActivationStepXValue, substituteActivationX, applyStepActivationX,
 * stripExtendedDiscardCostClauses, parseExtendedDiscardCost, ExtendedDiscardCost.
 */

export function readActivationStepXValue(stepAny: any): number | undefined {
  const raw = stepAny?.xValue;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

/** Replace {X} and a bare X in cost or effect text with the announced value. "times X" stays a quantity. */
export function substituteActivationX(text: string, xValue: number | undefined): string {
  const s = String(text || '');
  if (xValue === undefined) return s;
  const value = String(xValue);
  return s
    .replace(/\{X\}/gi, `{${value}}`)
    .replace(/\b[Xx]\b/g, (match, offset, source) => (
      /\btimes\s+$/i.test(String(source).slice(Math.max(0, Number(offset) - 12), Number(offset))) ? match : value
    ));
}

export function applyStepActivationX(stepAny: any, text: string): string {
  return substituteActivationX(text, readActivationStepXValue(stepAny));
}

const COUNT_WORD = '(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\\d+)';
const TYPE_WORD = '(?:creature|artifact|enchantment|land|instant|sorcery|planeswalker|nonland|noncreature)';
const DISCARD_HAND_RE = /\bdiscard\s+your\s+hand\b/gi;
const DISCARD_MANA_VALUE_RE = new RegExp(
  `\\bdiscard\\s+${COUNT_WORD}\\s+(?:${TYPE_WORD}\\s+)?cards?\\s+with\\s+mana\\s+value\\s+(?:x|\\d+)\\b`,
  'gi',
);

/**
 * Strip the discard clauses the base "discard N [type] card(s)" regexes do not cover. Call it
 * before those regexes so "with mana value X" is not left behind as an unsupported remainder.
 */
export function stripExtendedDiscardCostClauses(text: string): string {
  return String(text || '')
    .replace(DISCARD_MANA_VALUE_RE, ' ')
    .replace(DISCARD_HAND_RE, ' ')
    .replace(new RegExp(discardNamesSource, 'gi'), ' ')
    .replace(new RegExp(discardAlternativesSource, 'gi'), ' ');
}

export type ExtendedDiscardCost =
  | { kind: 'hand' }
  | { kind: 'manaValue'; countWord: string; typed?: string; manaValue: 'x' | number }
  | { kind: 'alternatives'; countWord: string; qualifiers: string[] }
  | { kind: 'names'; countWord: string; typed?: string; names: 'same' | 'different' };

export function parseExtendedDiscardCost(costText: string): ExtendedDiscardCost | null {
  const lower = String(costText || '').toLowerCase();
  if (/\bdiscard\s+your\s+hand\b/.test(lower)) return { kind: 'hand' };
  const m = lower.match(new RegExp(
    `\\bdiscard\\s+(${COUNT_WORD})\\s+(?:(${TYPE_WORD})\\s+)?cards?\\s+with\\s+mana\\s+value\\s+(x|\\d+)\\b`,
  ));
  if (!m) return parseQualifiedDiscardCost(costText);
  return {
    kind: 'manaValue',
    countWord: m[1],
    typed: m[2] || undefined,
    manaValue: m[3] === 'x' ? 'x' : Number(m[3]),
  };
}

const COLOR_WORDS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const discardAlternativesSource = '\\bdiscard\\s+(' + COUNT_WORD + ')\\s+([a-z]+)\\s+card\\s+or\\s+(?:an?\\s+)?([a-z]+)\\s+card\\b';
const discardNamesSource = '\\bdiscard\\s+(' + COUNT_WORD + ')\\s+(?:(' + TYPE_WORD + ')\\s+)?cards\\s+with\\s+(different\\s+names|the\\s+same\\s+name)\\b';

/** "Discard a land card or Shrine card", "three cards with different names", "two nonland cards with the same name". */
export function parseQualifiedDiscardCost(costText: string): ExtendedDiscardCost | null {
  const lower = String(costText || '').toLowerCase();
  const names = lower.match(new RegExp(discardNamesSource));
  if (names) {
    return { kind: 'names', countWord: names[1], typed: names[2] || undefined, names: /same/.test(names[3]) ? 'same' : 'different' };
  }
  const alternatives = lower.match(new RegExp(discardAlternativesSource));
  if (alternatives) {
    return { kind: 'alternatives', countWord: alternatives[1], qualifiers: [alternatives[2], alternatives[3]] };
  }
  return null;
}

function cardColors(card: any): string[] {
  if (Array.isArray(card?.colors)) return card.colors.map((c: any) => String(c).toUpperCase());
  const cost = String(card?.mana_cost || '').toUpperCase();
  return Object.values(COLOR_WORDS).filter((c) => new RegExp('[{/]' + c + '[}/]').test(cost));
}

/** A hand card matches "land", "Shrine", "red", "nonland" ... */
export function discardCardMatchesQualifier(card: any, qualifier: string): boolean {
  const q = String(qualifier || '').toLowerCase();
  const typeLine = String(card?.type_line || '').toLowerCase();
  if (COLOR_WORDS[q]) return cardColors(card).includes(COLOR_WORDS[q]);
  if (q === 'nonland') return !/\bland\b/.test(typeLine);
  if (q === 'noncreature') return !/\bcreature\b/.test(typeLine);
  return new RegExp('\\b' + q + 's?\\b').test(typeLine);
}

export function discardCardMatchesExtendedCost(card: any, cost: ExtendedDiscardCost): boolean {
  if (cost.kind === 'alternatives') return cost.qualifiers.some((q) => discardCardMatchesQualifier(card, q));
  if (cost.kind === 'names' && cost.typed) return discardCardMatchesQualifier(card, cost.typed);
  return true;
}

const cardNameKey = (card: any) => String(card?.name || '').split(' // ')[0].trim().toLowerCase();

/** The chosen cards all share a name ('same') or all have different names ('different'). */
export function discardNamesConstraintMet(cards: readonly any[], names: 'same' | 'different'): boolean {
  if (cards.some((card) => !card || !cardNameKey(card))) return false;
  const distinct = new Set(cards.map(cardNameKey)).size;
  return names === 'same' ? distinct === 1 : distinct === cards.length;
}

/** Whether some choice of count cards from the hand meets the name rule. */
export function discardNamesConstraintPossible(hand: readonly any[], names: 'same' | 'different', count: number): boolean {
  const counts = new Map<string, number>();
  for (const card of hand) {
    const key = cardNameKey(card);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return names === 'same' ? [...counts.values()].some((n) => n >= count) : counts.size >= count;
}

/** True when the text is only discard clauses ("Discard a card"), so the discard prompt can pay the whole cost. */
export function isOnlyDiscardCostClauses(text: string): boolean {
  const s = String(text || '');
  if (!/\bdiscard\b/i.test(s)) return false;
  return stripExtendedDiscardCostClauses(s)
    .replace(new RegExp('\\bdiscard\\s+' + COUNT_WORD + '\\s+(?:' + TYPE_WORD + '\\s+)?cards?\\b(?:\\s+at\\s+random\\b)?', 'gi'), ' ')
    .replace(/\band\b/gi, ' ')
    .replace(/[\s,]+/g, ' ')
    .trim() === '';
}

/**
 * "Tap X untapped tokens you control": once the player picks the permanents, X is that count.
 * Rewrites the step's cost/effect text and records xValue (no-op for fixed-count tap costs).
 */
export function applyVariableTapXToStep(stepAny: any, tappedCount: number): void {
  if (!stepAny || stepAny.tapCostVariableX !== true) return;
  const x = Math.max(0, Math.floor(Number(tappedCount) || 0));
  for (const key of ['abilityText', 'activatedAbilityText', 'manaCost', 'description']) {
    if (typeof stepAny[key] === 'string') stepAny[key] = substituteActivationX(stepAny[key], x);
  }
  stepAny.xValue = x;
  delete stepAny.tapCostVariableX;
}
