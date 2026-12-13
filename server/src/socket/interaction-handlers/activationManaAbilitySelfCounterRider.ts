/**
 * Mana-ability riders that put counters on the source ("{T}: Add {R}. Put a charge counter on this artifact.",
 * Vulshok Factory). Mana abilities don't use the stack (CR 605.3b), so the rider happens with the mana.
 * Counters go through updateCounters (replacement effects, persistence).
 *
 * Public entry: applyManaAbilitySelfCounterRider (used by interactionActivateBattlefieldAbilityPersist.ts).
 */
import { updateCounters } from "../../state/modules/counters_tokens.js";

const AMOUNT_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function applyManaAbilitySelfCounterRider(game: any, permanentId: string, cardName: string, abilityText: string): number {
  const text = String(abilityText || "").replace(/\u2019/g, "'").trim();
  const effect = text.includes(":") ? text.split(":").slice(1).join(":").trim() : text;
  const sentences = effect.split(/(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
  if (!sentences.some((s) => /^add\b/i.test(s))) return 0;
  const names = [cardName, String(cardName || "").split(",")[0]].filter(Boolean).map(escapeRegExp).join("|");
  const selfRef = `(?:this (?:artifact|land|creature|permanent|enchantment)|~${names ? "|" + names : ""})`;
  const rider = new RegExp(`^put (a|an|one|two|three|four|five|six|\\d+) ([a-z0-9+\\-/]+) counters? on ${selfRef}\\.?$`, "i");
  let added = 0;
  for (const sentence of sentences) {
    const match = sentence.match(rider);
    if (!match) continue;
    const word = match[1].toLowerCase();
    const amount = AMOUNT_WORDS[word] ?? Number.parseInt(word, 10);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    updateCounters(game, permanentId, { [match[2].toLowerCase()]: amount });
    added += amount;
  }
  return added;
}
