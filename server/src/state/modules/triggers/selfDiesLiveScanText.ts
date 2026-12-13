/**
 * AM-23: self leaves-the-battlefield trigger lines (CR 603.10a) that the live
 * self-dies scan in getDeathTriggers does not see, and full multi-sentence
 * effect text for the lines it does see.
 */
import { cardSelfNameRegexAlternation } from "./types.js";
import { timingTriggerEffect } from "./timing-effect-extraction.js";

function selfAlternation(cardName: string): string {
  const named = cardSelfNameRegexAlternation(cardName);
  return named ? `~|this creature|${named}` : '~|this creature';
}

/**
 * Printed lines of a dying creature whose subject is itself but that the live
 * self-dies regex misses: "this creature or another <qualified> ... dies" and
 * "this creature is put into a/your graveyard from the battlefield".
 */
export function printedSelfLeaveLinesMissedByLiveScan(permanent: any): string {
  const text = String(permanent?.card?.oracle_text || '');
  if (!text) return '';
  const alt = selfAlternation(String(permanent?.card?.name || ''));
  const live = new RegExp(
    `when(?:ever)?\\s+(?:${alt})(?:\\s+or\\s+another\\s+(?:nontoken\\s+)?creatures?(?:\\s+you\\s+control)?)?\\s+dies\\b`,
    'i',
  );
  const selfSubject = new RegExp(
    `when(?:ever)?\\s+(?:${alt})\\s+(?:or\\s+another\\b|is\\s+put\\s+into\\s+(?:a|your|its\\s+owner's)\\s+graveyard\\s+from\\s+the\\s+battlefield)`,
    'i',
  );
  return text
    .split(/\r?\n/)
    .filter((line) => selfSubject.test(line) && !live.test(line))
    .join('\n');
}

/** Full ability text after a live self-dies match (keeps later sentences of the same ability). */
export function fullSelfDiesEffectText(text: string, match: RegExpMatchArray, effect: string): string {
  if (!effect || /^choose one\b/i.test(effect)) return effect;
  let full = '';
  try {
    full = String(timingTriggerEffect(text, match) || '').trim();
  } catch {
    return effect;
  }
  if (!full || full.length <= effect.length) return effect;
  const head = effect.toLowerCase().replace(/[.\s]+$/, '');
  if (!full.toLowerCase().startsWith(head)) return effect;
  // The live match stops at the period inside a quoted ability ("This token can't block."): keep the closing quote
  // with the head so the quoted text stays one piece.
  const closingQuote = full.slice(head.length).match(/^\.?["\u201d]/);
  const headEnd = head.length + (closingQuote ? closingQuote[0].length : 0);
  // Keep only plain continuation sentences; stop at the first sentence the legacy path owns.
  // "If you do" stays when it targets nothing (Triumph of Saint Katherine: "If you do, shuffle that pile ...").
  const rest = full.slice(headEnd).replace(/^[.\s]+/, '');
  const kept: string[] = [];
  for (const sentence of rest.split(/(?<=[.)])\s+/)) {
    const s = sentence.trim();
    if (!s) continue;
    if (/^(?:\(|(?:it|he|she|they)(?:'s|'re|\u2019s| is| are| gains?| has| have)\b|(?:its|his|her|their)\b|if you do\b(?=[^.]*\btarget)|when you do\b)/i.test(s)) break;
    kept.push(s);
  }
  if (kept.length === 0) return closingQuote ? full.slice(0, headEnd) : effect;
  return closingQuote ? `${full.slice(0, headEnd)} ${kept.join(' ')}` : `${full.slice(0, head.length)}. ${kept.join(' ')}`;
}
