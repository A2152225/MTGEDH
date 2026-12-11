/**
 * Goblin Charbelcher: "Reveal cards from the top of your library until you reveal a land card. This artifact
 * deals damage equal to the number of nonland cards revealed this way to any target. If the revealed land card
 * was a Mountain, this artifact deals double that damage instead."
 *
 * Alexander, Ship's Fool: "... deals X damage ... where X is the greatest mana value among cards revealed this way."
 *
 * Cluster: reading the cards a reveal step just showed.
 *   - "the number of nonland cards revealed this way" / "twice the number of ..." (damage amount)
 *   - "the greatest mana value among cards revealed this way" (damage / PT amount)
 *   - "the revealed land card was a Mountain" (condition for the doubled replacement)
 * Both read the cards recorded on the execution context by the reveal_top step (lastRevealedCards, falling
 * back to lastMovedCards), so they only answer when a reveal actually happened first.
 */
import type { OracleIRExecutionContext } from './oracleIRExecutionTypes';
import { getCardManaValue } from './oracleIRExecutorPlayerUtils';

function readTypeLine(card: any): string {
  return String(card?.type_line ?? card?.card?.type_line ?? card?.typeLine ?? '').toLowerCase();
}

export function readRevealedCards(ctx: OracleIRExecutionContext, runtime?: { readonly lastMovedCards?: readonly any[] }): any[] {
  const revealed = (ctx as any)?.lastRevealedCards;
  if (Array.isArray(revealed) && revealed.length > 0) return revealed;
  const runtimeMoved = runtime?.lastMovedCards;
  if (Array.isArray(runtimeMoved) && runtimeMoved.length > 0) return [...runtimeMoved];
  const moved = (ctx as any)?.lastMovedCards;
  return Array.isArray(moved) ? moved : [];
}

function cardIsLand(card: any): boolean {
  return /\bland\b/.test(readTypeLine(card));
}

const REVEALED_THIS_WAY_COUNT =
  /^(twice )?(?:the number of )(nonland|land|creature|noncreature|instant or sorcery|artifact|nonartifact)? ?cards? revealed this way$/;

/** Returns null when the raw text is not a "cards revealed this way" count or nothing was revealed. */
export function resolveRevealedThisWayCount(
  normalizedRaw: string,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastMovedCards?: readonly any[] },
): number | null {
  const match = normalizedRaw.match(REVEALED_THIS_WAY_COUNT);
  if (!match) return null;
  const cards = readRevealedCards(ctx, runtime);
  if (cards.length === 0) return null;
  const kind = match[2] || '';
  const counted = cards.filter((card) => {
    const typeLine = readTypeLine(card);
    switch (kind) {
      case 'nonland': return !cardIsLand(card);
      case 'land': return cardIsLand(card);
      case 'creature': return /\bcreature\b/.test(typeLine);
      case 'noncreature': return !/\bcreature\b/.test(typeLine);
      case 'artifact': return /\bartifact\b/.test(typeLine);
      case 'nonartifact': return !/\bartifact\b/.test(typeLine);
      case 'instant or sorcery': return /\b(?:instant|sorcery)\b/.test(typeLine);
      default: return true;
    }
  }).length;
  return match[1] ? counted * 2 : counted;
}

const GREATEST_MV_AMONG_REVEALED_THIS_WAY =
  /^(?:x is )?the greatest mana value among cards revealed this way$/i;

/**
 * "the greatest mana value among cards revealed this way" — max CMC among lastRevealedCards.
 * Returns 0 when cards were revealed but all lack a readable mana value; null when the raw text
 * does not match or nothing was revealed yet.
 */
export function resolveGreatestManaValueAmongRevealedThisWay(
  normalizedRaw: string,
  ctx: OracleIRExecutionContext,
  runtime?: { readonly lastMovedCards?: readonly any[] },
): number | null {
  const raw = String(normalizedRaw || '').trim();
  if (!GREATEST_MV_AMONG_REVEALED_THIS_WAY.test(raw)) return null;
  const cards = readRevealedCards(ctx, runtime);
  if (cards.length === 0) return null;
  let greatest = 0;
  let sawValue = false;
  for (const card of cards) {
    const mv = getCardManaValue(card);
    if (mv === null || !Number.isFinite(mv)) continue;
    sawValue = true;
    greatest = Math.max(greatest, Math.max(0, Math.floor(mv)));
  }
  return sawValue ? greatest : 0;
}

/**
 * "the revealed land card was a Mountain": true when the last revealed land card carries that subtype.
 * Returns undefined for any other clause, null when no land card was revealed to judge.
 */
function cardName(card: any): string {
  return String(card?.name || card?.card?.name || '').trim().toLowerCase();
}

/** "a card with the chosen name was revealed" (Tunnel Vision). Undefined for any other clause. */
export function tryEvaluateChosenNameWasRevealed(
  normalizedRaw: string,
  ctx: OracleIRExecutionContext,
): boolean | null | undefined {
  if (normalizedRaw !== 'a card with the chosen name was revealed') return undefined;
  const chosenName = String(
    ctx.selectorContext?.chosenCardName || ctx.chosenCardName || '',
  ).trim().toLowerCase();
  if (!chosenName) return null;
  return readRevealedCards(ctx).some((card) => cardName(card) === chosenName);
}

export function tryEvaluateRevealedLandCardWasSubtype(
  normalizedRaw: string,
  ctx: OracleIRExecutionContext,
): boolean | null | undefined {
  const match = normalizedRaw.match(/^the revealed land card was an? ([a-z]+)$/);
  if (!match) return undefined;
  const subtype = match[1]!;
  const lands = readRevealedCards(ctx).filter(cardIsLand);
  if (lands.length === 0) return null;
  const land = lands[lands.length - 1];
  return new RegExp(`\\b${subtype}\\b`).test(readTypeLine(land));
}